/* Owner-only folders for everything Cowork keeps on disk.
 *
 * Another account on the computer cannot list or open anything below a folder
 * whose mode is 0700. Cowork therefore pins every folder it owns to 0700: each
 * data home, each account root, and each repository's `.claude-mindshub`. New
 * files inside need no mode of their own. Installs from before the pin carry
 * 0755 folders and 0644 files, so each home also gets one pass that strips the
 * group and other bits from every entry.
 *
 * There is no process umask on purpose: it would also change the modes of the
 * files Cowork's tools write in the user's own repositories.
 *
 * Windows: chmod there only toggles the read-only flag, and the profile's
 * access list already admits only the user, SYSTEM and Administrators, so the
 * pin and the pass do nothing on win32. A folder Cowork creates inside a
 * repository can sit outside the profile, and so can a home a link relocates,
 * so those get an owner-only access list instead (`restrictToOwnerOnWindows`),
 * once their owner is checked. */
import { execFile, execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import { ACCOUNTS_DIR, ORGS_DIR } from './account-data';
import { retryOnTransientLock } from './fs-retry';

const LOGGER = 'main.private-files';
const PRIVATE_DIR_MODE = 0o700;
const OWNER_BITS = 0o700;
const OWNER_READ_WRITE = 0o600;
const OWNER_READ = 0o400;
const GROUP_AND_OTHER = 0o077;
const GROUP_AND_OTHER_WRITE = 0o022;
const OWNER_LIST_AND_SEARCH = 0o500;
const MODE_BITS = 0o7777;

/** The platform the chmod decisions follow. A parameter so tests can run the
 *  Linux and the Windows behavior on any machine. */
export interface PlatformOption {
  platform?: NodeJS.Platform;
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

function currentUid(): number {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('[private-files] this platform reports no user id');
  return uid;
}

/* Read at call time rather than at import, so a test that replaces fs with a
 * partial mock can still import the modules that use this one. */
function openNoFollowFlags(extra: number): number {
  return fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | extra;
}

const stripGroupAndOther = (mode: number) => mode & MODE_BITS & ~GROUP_AND_OTHER;

/** Why Cowork refused to use a folder, or an entry in it, as a private one.
 *  `link`: a link Cowork does not follow. `foreign-link`: a link another
 *  account owns, or one that resolves to nothing or to another account's entry.
 *  `dangling-link`: a link that points at nothing, where another account could
 *  later put what it points at. `owner-unreadable`: an entry whose owner
 *  Windows would not show the user, which may be another account's.
 *  `unlistable`: a folder of the user's that Cowork can't open to check what
 *  is inside it. `constrained-language`: an access-list step failed, or the
 *  folder's owner reads as Everyone, as every owner does on a FAT or exFAT
 *  drive, and Windows could not identify the filesystem under PowerShell's
 *  Constrained Language mode. `not-a-folder`: an entry that
 *  must be a folder, such as a task's checkout, is something else.
 *  `another-owner-in-home`: entries another account owns in a Cowork home,
 *  root's files another account can write there, root's or an
 *  administrator's links whose resolution, or the entry it reaches, another
 *  account can change, or, on Linux, the tops of FUSE mounts another account
 *  made there, which the home pass or the mount table found, named up to
 *  `NAMED_ENTRIES_CAP`.
 *  `writable-outside-checkout`: a link in a task's checkout reaches a folder
 *  outside the checkout that the group or others can write.
 *  `cannot-remove-shared-folder`: a folder that holds code the user runs, and
 *  that other accounts could write, which Cowork could not remove.
 *  `tool-environment-unchecked`: a folder that holds code the user runs, which
 *  Cowork has not finished checking, or could not check.
 *  `others-fuse-mount`: on Linux, `entry` is the top of a FUSE mount another
 *  account made, which sits at, above or inside what Cowork keeps, or beside
 *  it where a folder's listing leaves the way open (`refusalOfFileAt`,
 *  `refusalOfFolderTree`), which only an unmount ends; `missing`, where it is
 *  set, is the name not made yet whose making lets the check go on, in the
 *  start gate's words.
 *  `mount-table-unread`: on Linux, a check after the start gate could not
 *  read the mount table, so it can't tell whether another account's FUSE
 *  mount sits at, above or inside `entry`, and it refuses, as the gate
 *  refuses the start, in the gate's words (`MountTableUnread`). */
export type PrivateFolderRefusal =
  | 'link'
  | 'foreign-link'
  | 'dangling-link'
  | 'another-owner'
  | 'owner-unreadable'
  | 'unlistable'
  | 'access-list'
  | 'constrained-language'
  | 'not-a-folder'
  | 'another-owner-in-home'
  | 'shared-settings-file'
  | 'external-link-unchecked'
  | 'writable-outside-checkout'
  | 'cannot-remove-shared-folder'
  | 'tool-environment-unchecked'
  | 'others-fuse-mount'
  | 'mount-table-unread';

/** Entries a refusal names: the first `NAMED_ENTRIES_CAP` it found, and how
 *  many it found in all. */
export interface EntryList {
  entries: readonly string[];
  count: number;
}

/** The entries a refusal names (`EntryList`). `mounts`: those of them that
 *  are the tops of FUSE mounts another account made, on Linux, named first,
 *  with how many such tops it found in all. Neither a delete nor a chown
 *  changes one, since both would go to that account's daemon: only an
 *  unmount ends one. */
export interface NamedEntries extends EntryList {
  mounts?: EntryList;
}

/** How many entries a refusal of a home names before it gives only a count. */
export const NAMED_ENTRIES_CAP = 5;

/* `a`, `a and b`, `a, b, c and 4 more`, or `4 more entries` where it names
 * none, each name shown in one line (`shownInOneLine`), since a mount top
 * among them is a name another account chose. */
function listOfEntries({ entries, count }: EntryList): string {
  const shown = entries.map(shownInOneLine);
  const more = count - shown.length;
  if (shown.length === 0) return `${more} more ${more === 1 ? 'entry' : 'entries'}`;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length < 2) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

const REFUSAL_MESSAGES: Record<PrivateFolderRefusal, (entry: string, named: NamedEntries, missing: string | undefined) => string> = {
  'not-a-folder': (entry) => `${entry} is not a folder`,
  link: (entry) => `${entry} is a link Cowork does not follow`,
  'foreign-link': (entry) => `${entry} is a link another account owns, or one that resolves to nothing or to another account's entry`,
  'dangling-link': (entry) => `${entry} is a link that points at nothing, where another account could later put what it points at`,
  'another-owner': (entry) => `Another account owns ${entry}`,
  'owner-unreadable': (entry) => `Windows would not show who owns ${entry}, which may belong to another account`,
  unlistable: (entry) => `Cowork could not open ${entry} to check what is inside it`,
  'access-list': (entry) => `Could not give ${entry} an access list that admits only its user`,
  'constrained-language': (entry) => `Windows reports Everyone as the owner of ${entry}, or could not give it an access list that admits only its user, and Constrained Language mode keeps Cowork from asking whether its volume keeps access lists at all, as FAT and exFAT drives keep none`,
  /* A link among them may be root's, through a folder another account can
   * write or to an entry another account can write: once it is the user's,
   * the pass takes it without following it, and what it leads to is still
   * that account's to change, so a link must go. */
  'another-owner-in-home': (_entry, named) => {
    const mounts = named.mounts ?? { entries: [], count: 0 };
    const unmount = `Another account mounted its own files at ${listOfEntries(mounts)} in your Cowork folder, which neither a delete nor a chown changes. Unmount ${mounts.count === 1 ? 'it' : 'them'}, or ask an administrator to, then start Cowork again`;
    // Every mount top counts here, a top past the names included, so none of them gets the advice below.
    const owned: EntryList = { entries: named.entries.filter((entry) => !mounts.entries.includes(entry)), count: named.count - mounts.count };
    if (owned.count === 0) return unmount;
    const them = owned.count === 1 ? 'it' : 'them';
    const lead = owned.count === 1 ? 'it leads' : 'they lead';
    const owns = `Another account owns ${listOfEntries(owned)} in your Cowork folder, or can change ${them} or what ${lead} to. Have an administrator check ${them} and replace any unsafe entry with a private copy, then start Cowork again. Remove unsafe links without following them`;
    return mounts.count === 0 ? owns : `${unmount}. ${owns}`;
  },
  'shared-settings-file': (entry) => `${entry} shares its contents through a hard link outside Cowork’s control. Use a private copy of the settings file, then try again`,
  'external-link-unchecked': (entry) => `Cowork could not verify the directory linked from ${entry} without scanning other folders. Ask an administrator to point this link directly at a private folder containing only the required files, then try again`,
  'writable-outside-checkout': (entry) => `${entry} reaches, through a link, a folder outside the task's checkout that other accounts can write`,
  'cannot-remove-shared-folder': (entry) => `Cowork could not remove ${entry}, which other accounts could write, and which holds code that runs as you. Remove it, then start Cowork again`,
  'tool-environment-unchecked': (entry) => `Cowork has not finished checking whether another account could change ${entry}, which holds code that runs as you, so it won't start from it yet. Start Cowork again in a few minutes. If this keeps happening, remove that folder, and Cowork installs it again`,
  // The unmount and the folder to make, in the start gate's words (`startGateMessage`).
  'others-fuse-mount': (entry, _named, missing) => {
    const unmount = `Another account's FUSE mount at ${shownInOneLine(entry)} sits at, above or inside what Cowork keeps for you, or beside it in a folder whose listing doesn't show Cowork that the way there doesn't lead onto it, so that account's program would answer each look there. Neither a delete nor a chown changes a mount. Unmount it${repairCommand('sudo umount', entry)}, or ask an administrator to, then start Cowork again`;
    return missing === undefined ? unmount : `${unmount}. If ${shownInOneLine(missing)} isn't there yet, make it${repairCommand('mkdir -m 700', missing)} and start Cowork again instead`;
  },
  // The start gate's words for a table it can't read, for the one entry a check after it guards (`startGateMessage`).
  'mount-table-unread': (entry) => `Cowork could not read the mount table (/proc/self/mountinfo) to check that no other account's FUSE mount sits at, above or inside ${entry}. Start Cowork again`,
};

/** A refusal, with the entry it names, so the caller can tell the user which
 *  case it is and what to do. `named` holds every entry the message names,
 *  `entry` first; a refusal of one entry names only `entry`. The message
 *  shows each in one line (`shownInOneLine`), as the top of a FUSE mount
 *  another account named can hold a newline; `entry` and `named` keep each
 *  as it is. `missing`, for the top of another account's FUSE mount beside a
 *  name not made yet in a folder on the way, is the path of that name:
 *  making a folder there lets the check go on (`TopReached`), and Code mode's
 *  message says so. */
export class PrivateFolderError extends Error {
  readonly named: NamedEntries;
  readonly missing?: string;

  constructor(readonly refusal: PrivateFolderRefusal, readonly entry: string, options?: { cause?: unknown; named?: NamedEntries; missing?: string }) {
    const named = options?.named ?? { entries: [entry], count: 1 };
    super(REFUSAL_MESSAGES[refusal](refusal === 'others-fuse-mount' ? entry : shownInOneLine(entry), named, options?.missing), options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'PrivateFolderError';
    this.named = named;
    this.missing = options?.missing;
  }
}

/** Why the start gate refused Cowork's start (`othersFuseStartRefusal`).
 *  `others-fuse-mount`: the top of a FUSE mount another account made sits at,
 *  above or inside `folder`, one of the folders the gate guards.
 *  `others-fuse-beside`: such a top sits at an entry of a folder on the way
 *  to `folder`, and that folder's listing leaves open whether the way's next
 *  name finds it (`topsTheListingLeavesOpen`): the folder doesn't list that
 *  name or the top's own name byte for byte, that name folds to the top's own
 *  name, or the folder can't be listed. `missing` is the path of that name
 *  where the listing worked, shows the top's own name and doesn't show that
 *  name, which doesn't fold to it: making a folder there lets the start go
 *  on.
 *  `holder-unseen`: the gate's look at `holder`, a folder that holds such a
 *  top at `top` and that may be on the way to `folder` by another spelling
 *  of its path, failed with an error that ends no lookup of the user's, as
 *  EIO (`HolderUnseen`), where the answer could change the verdict and no
 *  folder's walk was refused by such a top (`GateRun.unseen`).
 *  `mount-table-unread`: the Linux mount table could not be read, so the gate
 *  could not tell. `folder-unresolved`: a name on the way to `folder`, or
 *  the listing of `folder` (`rootsIn`), failed for a reason the next lookup
 *  may not meet, as EIO, rather than one that ends every lookup there
 *  (`GATE_WALK_ENDS`), or the listing failed at one of its entries
 *  (`isOwnListingFailure`), so the gate could not tell where the folder is
 *  or what it holds; or `folder` is one the user may search but not list,
 *  where a lookup by name reaches a root the gate can't see (`lookupsEndAt`);
 *  or a link on the way holds text that is no valid UTF-8 (`LinkTextNotUtf8`). */
export type StartGateRefusal =
  | { kind: 'others-fuse-mount'; top: string; folder: string }
  | { kind: 'others-fuse-beside'; top: string; folder: string; missing?: string }
  | { kind: 'mount-table-unread' }
  | { kind: 'folder-unresolved'; folder: string }
  | { kind: 'holder-unseen'; holder: string; top: string; folder: string };

/** `path` with each character that isn't printable, such as a newline, a
 *  tab or another control character, shown as `?`, as cowork-server's start
 *  gate shows it (`_shown_in_one_line`): printable is anything but Unicode's
 *  "Other" and "Separator" characters, the space excepted, as Python's
 *  `str.isprintable` takes it. The refusal is one message, and a mount point
 *  another account named, or a root's name under a home, can hold any
 *  character but a slash and a NUL, a newline included, and any byte, one in
 *  no valid UTF-8 sequence included, which the table's reader keeps as a lone
 *  surrogate, an "Other" character (`mountTableText`). The command the
 *  message gives names the top as shown, as cowork-server's does, so for a
 *  top that holds such a character it unmounts nothing, and runs nothing
 *  either. Code mode's messages show the entry they name the same way
 *  (coding-workspace.ts). */
export function shownInOneLine(path: string): string {
  return Array.from(path, (character) => (character !== ' ' && /[\p{C}\p{Z}]/u.test(character) ? '?' : character)).join('');
}

/** `text` as one word for a POSIX shell, as Python's `shlex.quote` writes it,
 *  and so as cowork-server's start gate gives it: as it is when it holds only
 *  ASCII letters and digits and `_@%+=:,./-`, otherwise in single quotes, with
 *  each single quote in it written as `'"'"'`. A mount point another account
 *  named can hold a `;`, a `$(` or a quote, and the gate's message and Code
 *  mode's put it in a command the user may copy into a terminal. As one word,
 *  it stays one argument to that command, and the shell runs nothing it
 *  holds. */
export function shellWord(text: string): string {
  if (text === '') return "''";
  if (!/[^\w@%+=:,./-]/.test(text)) return text;
  return `'${text.replaceAll("'", `'"'"'`)}'`;
}

/** Do not offer a copyable command for a path whose display loses bytes. */
export function repairCommand(command: 'sudo umount' | 'mkdir -m 700', entry: string): string {
  if (entry !== shownInOneLine(entry) || entry.includes('\uFFFD') || !path.isAbsolute(entry)) return '';
  return ` (${command} ${shellWord(entry)})`;
}

/* `entry` as a refusal names a folder Cowork keeps: from `~` where it is in
 * the home folder, `~` for the home folder itself, else in full, as anton
 * names `~/.anton` and cowork-server names a folder (`shown_from_home`). A
 * path in a command the message gives, which a shell would take `~` in as a
 * folder's name once quoted, is never shown so. */
function shownFromHome(entry: string): string {
  const relative = path.relative(os.homedir(), entry);
  if (relative === '') return '~';
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return entry;
  return `~/${relative}`;
}

/* The start gate's message for `refusal`, in the words anton's and
 * cowork-server's gates use, with Cowork's name: each path in one line
 * (`shownInOneLine`), a folder the gate guards from `~` (`shownFromHome`),
 * and a path in a command as one word for the shell (`shellWord`). */
function startGateMessage(refusal: StartGateRefusal): string {
  switch (refusal.kind) {
    case 'others-fuse-mount': {
      const top = shownInOneLine(refusal.top);
      return `Cowork won't start, because another account's FUSE mount at ${top} sits at, above or inside ${shownInOneLine(shownFromHome(refusal.folder))}, which Cowork keeps private to you. Unmount it${repairCommand('sudo umount', refusal.top)}, or ask an administrator to, then start Cowork again`;
    }
    case 'others-fuse-beside': {
      const top = shownInOneLine(refusal.top);
      const beside = `Cowork won't start, because another account's FUSE mount at ${top} sits in a folder on the way to ${shownInOneLine(shownFromHome(refusal.folder))}, which Cowork keeps private to you, and Cowork could not tell from that folder's listing that the way doesn't lead onto it. Unmount it${repairCommand('sudo umount', refusal.top)}, or ask an administrator to, then start Cowork again`;
      if (refusal.missing === undefined) return beside;
      const missing = refusal.missing;
      return `${beside}. If ${shownInOneLine(missing)} isn't there yet, make it${repairCommand('mkdir -m 700', missing)} and start Cowork again instead`;
    }
    case 'mount-table-unread':
      return `Cowork won't start, because it could not read the mount table (/proc/self/mountinfo) to check that no other account's FUSE mount sits at, above or inside the folders Cowork keeps private to you. Start Cowork again`;
    case 'folder-unresolved':
      return `Cowork won't start, because it could not follow the path of ${shownInOneLine(shownFromHome(refusal.folder))} to check that no other account's FUSE mount sits at, above or inside it. Start Cowork again`;
    case 'holder-unseen':
      return `Cowork won't start, because it could not look at ${shownInOneLine(refusal.holder)}, which holds another account's FUSE mount at ${shownInOneLine(refusal.top)}, to tell whether the way to ${shownInOneLine(shownFromHome(refusal.folder))} passes through that folder. Start Cowork again`;
  }
}

/** The start gate's refusal of Cowork's start, with what it found
 *  (`StartGateRefusal`), so boot can show it and quit. */
export class StartRefused extends Error {
  constructor(readonly refusal: StartGateRefusal, options?: { cause?: unknown }) {
    super(startGateMessage(refusal), options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'StartRefused';
  }
}

/** An entry that changed while Cowork checked it, such as a folder swapped for
 *  another between two looks at it. Another account can cause this, so the
 *  check stops rather than use what it did not check; trying again checks the
 *  entry as it is then. */
export class ChangedWhileChecked extends Error {
  constructor(readonly entry: string) {
    super(`${entry} changed while Cowork checked it`);
    this.name = 'ChangedWhileChecked';
  }
}

/* The chmod errors that mean the filesystem keeps no modes, as WSL's /mnt/c,
 * exFAT and SMB shares answer. Any other error, such as EIO, ENOSPC, EROFS or
 * EACCES, is a real failure. */
const MODES_NOT_KEPT_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

function modesNotKept(err: unknown): boolean {
  return MODES_NOT_KEPT_CODES.has(errorCode(err) ?? '');
}

const warnedModesNotKept = new Set<string>();

/* A filesystem that keeps no modes or records no owner, such as WSL's /mnt/c,
 * exFAT, an SMB share or a VirtualBox shared folder, or a volume with no access
 * lists on Windows, leaves the folder as it is. No mode protects a folder
 * there, and refusing it would stop the user without stopping any reader.
 * Warned once per folder. */
function warnModesNotKept(entry: string, reason: string): void {
  if (warnedModesNotKept.has(entry)) return;
  warnedModesNotKept.add(entry);
  diagnostic(LOGGER, 'WARNING', 'private_files_the_filesystem_keeps_no_private_permissions', `[private-files] the filesystem keeps no private permissions (${reason}); the folder is used as it is`);
}

/* Whether this user owns a folder, from what its descriptor showed. */
type Ownership = 'owned' | 'not-recorded' | 'another-owner';

/* A filesystem that records no owner, such as a VirtualBox shared folder or a
 * CIFS share mounted without uid=, reports one foreign owner for every entry,
 * the ones this process makes included. So a folder that reports a foreign
 * owner gets a probe: a new file made in it. When that file reports a foreign
 * owner too, the filesystem records none. When it reports this user, the
 * folder's owner is real. A probe that can't be made leaves the folder
 * refused, and so does one whose name the kernel would cut short
 * (`throwIfPastPathMax`). */
function folderOwnership(fd: number, dir: string, seen: fs.Stats): Ownership {
  const uid = currentUid();
  if (seen.uid === uid) return 'owned';
  const anchor = openDirectoryPath(fd, dir);
  const name = `.cowork-owner-probe-${crypto.randomBytes(6).toString('hex')}`;
  const probe = path.join(anchor, name);
  let probeFd: number;
  try {
    throwIfPastPathMax(anchor, name);
    probeFd = fs.openSync(probe, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  } catch {
    return 'another-owner';
  }
  try {
    return fs.fstatSync(probeFd).uid === uid ? 'another-owner' : 'not-recorded';
  } finally {
    fs.closeSync(probeFd);
    fs.rmSync(probe, { force: true });
  }
}

/* Node's fchmod error names no path. The refusal names the entry it could not
 * change, and keeps the error's code and syscall, so a caller can still tell a
 * read-only filesystem (EROFS) from a failing disk (EIO). */
function chmodRefused(entry: string, err: unknown): NodeJS.ErrnoException {
  const code = errorCode(err);
  return Object.assign(new Error(`Could not change the mode of ${entry} (${code ?? 'unknown error'})`, { cause: err }), { code, syscall: 'fchmod', path: entry });
}

/* What chmodOwnEntry found and did: whether this user owns the entry, and
 * whether it changed the entry's mode, which reads back as the one wanted. */
interface OwnEntryChmod {
  ownership: Ownership;
  changed: boolean;
}

/* Open `entry` without following a link, and set its mode from what the
 * descriptor shows, when this user owns it. Working on the descriptor means a
 * name swapped for a link is refused (ELOOP) rather than followed. `wanted`
 * returns null to leave an entry as it is. A folder on a filesystem that
 * records no owner is used as it is, with a warning. A mode the filesystem
 * refuses (MODES_NOT_KEPT_CODES) or doesn't keep is a warning too, and counts
 * as no change; any other chmod error throws. */
function chmodOwnEntry(entry: string, flags: number, wanted: (seen: fs.Stats, fd: number) => number | null, beforeChange?: (fd: number) => void): OwnEntryChmod {
  const fd = fs.openSync(entry, openNoFollowFlags(flags));
  try {
    const seen = fs.fstatSync(fd);
    const ownership = seen.isDirectory() ? folderOwnership(fd, entry, seen) : seen.uid === currentUid() ? 'owned' : 'another-owner';
    if (ownership === 'not-recorded') warnModesNotKept(entry, 'owner_not_kept');
    if (ownership !== 'owned') return { ownership, changed: false };
    const mode = wanted(seen, fd);
    if (mode === null || mode === (seen.mode & MODE_BITS)) return { ownership, changed: false };
    beforeChange?.(fd);
    try {
      fs.fchmodSync(fd, mode);
    } catch (err) {
      if (!modesNotKept(err)) throw chmodRefused(entry, err);
      warnModesNotKept(entry, errorCode(err)!);
      return { ownership, changed: false };
    }
    if ((fs.fstatSync(fd).mode & MODE_BITS) !== mode) {
      warnModesNotKept(entry, 'mode_not_kept');
      return { ownership, changed: false };
    }
    return { ownership, changed: true };
  } finally {
    fs.closeSync(fd);
  }
}

/** What pinning a folder found. */
export interface PinnedFolder {
  /** False on a filesystem that records no owner, where every entry reports
   *  the same foreign one, so an owner comparison there means nothing. */
  ownershipRecorded: boolean;
  /** True when this run closed the folder to other accounts: the pin changed
   *  its mode to 0700, or Windows' owner-only list was applied. Until then it
   *  may have been open, and another account may have added an entry below
   *  it, so the one-time check of what is below runs again
   *  (`PrivateTreeOptions.closedThisRun`). */
  closedThisRun: boolean;
}

/* The Cowork homes refused in this process, by real path, with the refusal:
 * on Windows, a home outside the profile that `restrictHomeOutsideProfile`
 * found another account owns. POSIX's pin reads a home's owner every time,
 * but on Windows that takes a PowerShell run, so the pin refuses by this
 * record instead (`pinPrivateDir`), and so does the sidecar's start. A home
 * at or below the top of a FUSE mount another account made is not here: the
 * mount table shows it at every check (`refusalOfHome`). A home whose
 * pass or walk found entries another account owns is not here either: that
 * refuses only the sidecar's start (`HomeHold.foreignEntries`). */
const refusedHomes = new Map<string, PrivateFolderError>();

/** Record that the home at `home` is refused, with `refusal`, so every later
 *  pin of it and the sidecar's start refuse it in this process: on Windows, a
 *  home outside the profile that another account owns. */
export function recordRefusedHome(home: string, refusal: PrivateFolderError): void {
  if (refusal.refusal === 'mount-table-unread' || refusal.refusal === 'others-fuse-mount') return;
  refusedHomes.set(path.resolve(home), refusal);
  try {
    refusedHomes.set(fs.realpathSync.native(home), refusal);
  } catch {
    // An unreadable root stays refused by its original name.
  }
  homeRefusedHook?.();
}

/** Why the home at `home`, or a folder of one such as an account root, is
 *  refused, or null: on Linux, it is the top of a FUSE mount another account
 *  made, or sits below one, or is a link to such a place, which the mount
 *  table shows at every call, before any lookup there (`othersFuseFound`),
 *  whatever that account's daemon answers and whether or not a pass has run,
 *  or the table can't be read (`mount-table-unread`); otherwise, it is a home
 *  refused in this process, or sits in one (`recordRefusedHome`). */
export function refusalOfHome(home: string, { platform = process.platform }: PlatformOption = {}): PrivateFolderError | null {
  return othersFuseRefusal(home, platform) ?? recordedRefusalHolding(home);
}

/** Why Cowork neither looks into nor removes the folder at `folder`, one it
 *  keeps in a home or an account root, or null, asked before any lookup
 *  there: on Linux, the top of a FUSE mount another account made sits at the
 *  folder, above it or anywhere below it (`othersFuseAtOrBelow`), whose
 *  daemon would answer each look there for what the folder holds, and get
 *  each removal, since a recursive removal goes into every folder below,
 *  a mount's top included, or the table can't be read
 *  (`mount-table-unread`); otherwise, the folder sits in a home refused in
 *  this process (`recordRefusedHome`). For boot's sweep of empty quarantine
 *  roots and its record of whether the install had data, at the root and at
 *  each name their look for data looks at, a link there included
 *  (account-data.ts), the legacy import's sweep of stale copies
 *  (cowork-home.ts), and the browser's cleanup of its staged downloads
 *  (browser-host.ts). */
export function refusalOfFolderTree(folder: string, { platform = process.platform }: PlatformOption = {}): PrivateFolderError | null {
  let found: OthersFuseFound | null;
  try {
    found = othersFuseAtOrBelow(folder, platform);
  } catch (err) {
    if (err instanceof MountTableUnread) return err.refusalOf(folder);
    throw err;
  }
  return found === null ? recordedRefusalHolding(folder) : othersFuseTopRefusal(found);
}

/** Why Cowork neither reads nor writes the file at `file`, a file it keeps in
 *  a home, an account root or the legacy `~/.anton`, or null: on Linux, the
 *  file, or a folder above it, is the top of a FUSE mount another account
 *  made, as the kernel resolves its path, a link at its name included
 *  (`othersFuseFound`), whose daemon would answer each read there with
 *  whatever it serves, under whatever owner it reports, and get each write,
 *  or the table can't be read (`mount-table-unread`); or the folder that
 *  holds the file sits in a home refused in this process, on Windows one
 *  outside the profile that another account owns (`recordRefusedHome`),
 *  that folder still to be made included. Asked before any lookup of the
 *  file (`readOwnFileSync`, `readOwnFile`, `writePrivateFileSync`,
 *  `writeEnvFileAtomic`), and by the legacy import before it asks whether a
 *  file it would write is there. */
export function refusalOfFileAt(file: string, { platform = process.platform }: PlatformOption = {}): PrivateFolderError | null {
  return othersFuseRefusal(file, platform) ?? recordedRefusalHolding(path.dirname(file));
}

/** Why Cowork looks nothing up at the name `entry` itself, not even by an
 *  lstat, which follows no link there, or null: on Linux, the folder that
 *  holds it sits at or below the top of a FUSE mount another account made,
 *  as the kernel resolves its path, or the name itself is such a top, by the
 *  mount table, read before any lookup there (`othersFuseAtName`), whose
 *  daemon would answer that lstat; otherwise, that folder sits in a home
 *  refused in this process (`recordRefusedHome`). A top in a folder on the
 *  way, or in the folder that holds the name, whose listing leaves open
 *  which entry a lookup finds (`topNameMayReach`), counts too, and so does a
 *  link on the way whose text is no valid UTF-8 (`topInPlaceOf`). Where the
 *  walk fails, as where a look at a folder off the way fails
 *  (`HolderUnseen`) or a name on the way can't be read, a top the table
 *  names at or above `entry` as given still counts (`foundPastFailure`).
 *  Null where a name on the way can't be read and no top sits on that path
 *  as given. A table that can't be read refuses (`mount-table-unread`). For
 *  boot's sweep of quarantine roots, which looks at each folder it lists by
 *  its own lstat first (account-data.ts). */
export function refusalOfName(entry: string, { platform = process.platform }: PlatformOption = {}): PrivateFolderError | null {
  let fuse: FuseMountsSync | null;
  try {
    fuse = fuseMountsSync(platform);
  } catch (err) {
    if (err instanceof MountTableUnread) return err.refusalOf(entry);
    throw err;
  }
  let found: OthersFuseFound | null = null;
  if (fuse !== null) {
    try {
      const top = othersFuseAtName(entry, fuse);
      found = top === null ? null : { top, mount: true };
    } catch (err) {
      found = foundPastFailure(err, entry, fuse, { inside: false });
    }
  }
  return found === null ? recordedRefusalHolding(path.dirname(entry)) : othersFuseTopRefusal(found);
}

/* What a reader of the file at `file` meets before it opens it, by one read
 * of the Linux mount table: `another-owner` where `refusalOfFileAt` refuses
 * the file, or `others-link` where its name is a link another account owns
 * (`isOthersLinkForReader`), which `readOwnFileSync` and `readOwnFile` take
 * as none without a look through it; or null. The folder that holds the file,
 * and the file's own name, not followed, are judged by the table first
 * (`othersFuseAtName`), so the lstat of its name looks up nothing at or below
 * such a mount, a top at that very name included, and the link is judged
 * before the table's check of the file, which would follow it. That account
 * decides where its link leads, as into a folder of its own, where it can
 * mount its own filesystem at any moment, as right after the table was
 * read, and its daemon would then answer the look as it likes, or never. A
 * walk that fails for any reason but a missing name while the table lists
 * such a mount, or that meets a link whose text is no valid UTF-8, counts as
 * one (`walkLeavesOthersFuseOpen`). Throws `OwnerUnread`, with the
 * `mount-table-unread` refusal as its cause, where the table can't be read,
 * so the reader neither reads the file nor takes it as none, as where Windows
 * can't report a file's owner: a caller that only reads it takes it as none,
 * and a caller that merges a change into the file and writes it back, as
 * `updateEnvFile`, the keychain's fallback store, the organization pick and
 * a sign-out's account record do, writes nothing, rather than replace the
 * user's file once the table reads again. */
function readerRefusalAt(file: string, platform: NodeJS.Platform, inAntonHome: boolean): 'another-owner' | 'others-link' | null {
  let fuse: FuseMountsSync | null;
  try {
    fuse = fuseMountsSync(platform);
  } catch (err) {
    throw err instanceof MountTableUnread ? new OwnerUnread(file, { cause: err.refusalOf(file) }) : err;
  }
  if (fuse !== null) {
    try {
      if (othersFuseAtName(file, fuse) !== null) return 'another-owner';
    } catch (err) {
      if (walkLeavesOthersFuseOpen(err, fuse)) return 'another-owner';
      fuse = null;
    }
  }
  if (isOthersLinkForReader(file, inAntonHome, platform)) return 'others-link';
  if (fuse !== null) {
    try {
      if ('top' in resolveBesideOthersFuse(file, fuse)) return 'another-owner';
    } catch (err) {
      if (walkLeavesOthersFuseOpen(err, fuse)) return 'another-owner';
    }
  }
  return recordedRefusalHolding(path.dirname(file)) === null ? null : 'another-owner';
}

/* Whether a reader's walk beside the Linux mount table `fuse`, which failed
 * with `err`, leaves open whether the file sits at or below the top of a
 * FUSE mount another account made, so the reader reads nothing there: a
 * link on the way whose text is no valid UTF-8 (`topInPlaceOf`), or any
 * failure but a name that isn't there (ENOENT, ENOTDIR) while the table
 * lists such a mount anywhere. Another account that planted a link while an older build
 * left a folder open decides where it leads, as into a folder of its own. It
 * can make that folder unsearchable while the walk looks and searchable
 * again before the open, which then reaches its mount. Apart from that race,
 * the open meets the same failure, or one that passes, as EIO, so a reader
 * loses little it could read. */
function walkLeavesOthersFuseOpen(err: unknown, fuse: FuseMountsSync): boolean {
  if (topInPlaceOf(err) !== null) return true;
  if (['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) return false;
  return [...fuse.candidates.keys()].some((mountPoint) => isOthersFuseSync(fuse, mountPoint));
}

/* Whether the name `file` is a link another account owns, by its own lstat,
 * which follows no link at that name, so a reader takes it as none, as the
 * owner checks after its open would (`posixOwnerOf`, `readLinkInAntonHome`).
 * Root's and an administrator's link directly in the legacy `~/.anton`
 * (`inAntonHome`) is left to the root rule, which judges where it leads
 * (`rootsLeftoverInAntonHomeSync`), and so is any link on a filesystem that
 * records no owner (`folderRecordsOwners`), where every entry reports the
 * same foreign one. Off Windows only (`othersLinkOwner`). An lstat that fails
 * is left to the read, which meets the same error. */
function isOthersLinkForReader(file: string, inAntonHome: boolean, platform: NodeJS.Platform): boolean {
  try {
    const owner = othersLinkOwner(file, platform);
    if (owner === null) return false;
    if (inAntonHome && (owner === ROOT_UID || countsLikeRoot(owner, directoryOnceSync(platform)()))) return false;
    return folderRecordsOwners(path.dirname(file));
  } catch {
    return false;
  }
}

/** Whether the name `entry` is a link another account owns, by its own
 *  lstat, which follows no link at that name: one whose owner is not the
 *  user, on a filesystem that records owners (`folderRecordsOwners`). One
 *  that records none, as a CIFS share mounted without uid=, reports the same
 *  foreign owner for every entry, the user's own links included, so a link
 *  there is the user's to place, as the pass and each reader take it. Off
 *  Windows only (`othersLinkOwner`). Throws where the lstat, or the look at
 *  whether the folder that holds it records owners, fails. For the account
 *  roots' lists and looks, which neither list nor look through such a link
 *  (account-data.ts). */
export function isAnotherAccountsLink(entry: string, { platform = process.platform }: PlatformOption = {}): boolean {
  return othersLinkOwner(entry, platform) !== null && folderRecordsOwners(path.dirname(entry));
}

/* The owner of the link at the name `entry`, by its own lstat, which follows
 * no link there, where that owner is not the user; null where nothing is
 * there, where it is no link, where the user owns it, and on Windows, where
 * lstat reports no owner and the walk of a home outside the profile judges
 * a link's own owner instead (`readOwnerCheckedFileSync`,
 * `readOwnFileOnWindows`). Throws where the lstat fails. */
function othersLinkOwner(entry: string, platform: NodeJS.Platform): bigint | null {
  if (platform === 'win32') return null;
  const named = fs.lstatSync(entry, { bigint: true, throwIfNoEntry: false });
  return named === undefined || !named.isSymbolicLink() || named.uid === BigInt(currentUid()) ? null : named.uid;
}

/** Throws why Cowork writes nothing at `file`, a file it keeps in a home or
 *  an account root (`refusalOfFileAt`), before any lookup there: for each
 *  writer of such a file, `writePrivateFileSync` and `writeEnvFileAtomic`
 *  included, the account records and browser store, which write their own
 *  temp file and rename or link it into place, and each caller that makes
 *  the file's folder first or removes the file, which asks it before that. */
export function throwIfFileRefused(file: string): void {
  const refused = refusalOfFileAt(file);
  if (refused !== null) throw refused;
}

/** Throws why the home at `home` is refused (`refusalOfHome`), for a store
 *  that keeps a credential in a Cowork home without pinning it first, as the
 *  refresh token's and the keychain's fallback files on Linux with no Secret
 *  Service: in a home that is another account's FUSE mount, that account's
 *  daemon would get each credential written there, and could serve one of its
 *  own in its place. */
export function throwIfHomeRefused(home: string): void {
  const refused = refusalOfHome(home);
  if (refused !== null) throw refused;
}

/* `others-fuse-mount`, naming the top, for the entry at `entry` when it, or
 * a folder above it, is the top of a FUSE mount another account made, by
 * the Linux mount table, as the kernel resolves its path
 * (`othersFuseFound`), `mount-table-unread` where that table can't be read,
 * or null: a home, a file Cowork keeps, Code mode's `.claude-mindshub`, or
 * the legacy `~/.anton` before its pass (`tightenLegacyHome`). */
function othersFuseRefusal(entry: string, platform: NodeJS.Platform): PrivateFolderError | null {
  let found: OthersFuseFound | null;
  try {
    found = othersFuseFound(entry, platform);
  } catch (err) {
    if (err instanceof MountTableUnread) return err.refusalOf(entry);
    throw err;
  }
  return found === null ? null : othersFuseTopRefusal(found);
}

/* `others-fuse-mount` for `found`, which names a mount's top as one of the
 * refusal's mounts (`NamedEntries.mounts`), says to unmount it, since
 * neither a delete nor a chown changes it, and keeps the name not made yet
 * whose making lets the check go on (`OthersFuseFound.missing`); a link
 * named in a top's place (`topInPlaceOf`) is no mount, and refuses as
 * `another-owner`. */
function othersFuseTopRefusal({ top, mount, missing }: OthersFuseFound): PrivateFolderError {
  const named = { entries: [top], count: 1 };
  if (!mount) return new PrivateFolderError('another-owner', top);
  return new PrivateFolderError('others-fuse-mount', top, missing === undefined ? { named: { ...named, mounts: named } } : { named: { ...named, mounts: named }, missing });
}

/* The refusal recorded for a home that is the folder at `folder`, or holds it
 * (`recordRefusedHome`), or null. A folder still to be made counts by the
 * nearest folder above it that is there (`realPathOfNearestEntry`), since a
 * writer that makes its folder first, as the account records and the browser
 * store do, would make it there. */
function recordedRefusalHolding(folder: string): PrivateFolderError | null {
  if (refusedHomes.size === 0 && accountRootsNotTheUsers.size === 0) return null;
  const refusedAt = (candidate: string) => {
    for (const [home, refusal] of refusedHomes) {
      if (isInsideFolder(home, candidate)) return refusal;
    }
    // A refused accounts container also rules out newly named children.
    // Check the identity so a replacement made by the user can be used.
    for (const [root, identity] of accountRootsNotTheUsers) {
      if (isInsideFolder(root, candidate) && entryIdentity(root) === identity) return new PrivateFolderError('another-owner', root);
    }
    return null;
  };
  return refusedAt(path.resolve(folder)) ?? refusedAt(realPathOfNearestEntry(folder));
}

/* The real path of `entry`, or, where it is not there or a name above it is
 * no folder, of the nearest folder above it that is there. */
function realPathOfNearestEntry(entry: string): string {
  let at = path.resolve(entry);
  for (;;) {
    try {
      return fs.realpathSync.native(at);
    } catch (err) {
      const above = path.dirname(at);
      if (!['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '') || above === at) throw err;
      at = above;
    }
  }
}

/* What a Cowork home's one-time pass, or its Windows walk, found in this
 * process that holds the sidecar's start, or the OTA UI cache, back for the
 * rest of the launch, by the home's real path. Nothing else is held: a pin of
 * the home, and so sign-in and every settings write, go on.
 * - `foreignEntries`: entries another account owns in the home
 *   (`another-owner-in-home`), which the start, the install check, the
 *   updater and the UI cache all read (`startRefusalOfHome`).
 * - `toolEnvironment`: on Windows, a `uv` the walk found another account could
 *   write and could not remove (`cannot-remove-shared-folder`), which
 *   `toolEnvironmentRefusal` returns there, as POSIX's verdict refuses one.
 * - `uiCacheHeld`: an OTA UI cache the pass or the walk could not remove, which
 *   the window does not serve and the updater does not write into
 *   (`cacheIsHeldForHome` in ui-updater.ts). */
interface HomeHold {
  foreignEntries: PrivateFolderError | null;
  toolEnvironment: PrivateFolderError | null;
  uiCacheHeld: boolean;
}

const homeHolds = new Map<string, HomeHold>();

/* Change what `homeHolds` holds for the home at `home`. */
function holdHome(home: string, change: (hold: HomeHold) => void): void {
  const real = fs.realpathSync.native(home);
  const hold = homeHolds.get(real) ?? { foreignEntries: null, toolEnvironment: null, uiCacheHeld: false };
  change(hold);
  homeHolds.set(real, hold);
}

/* Called each time the pass or the Windows walk records a refusal of the
 * sidecar's start for a home (`recordStartRefusal`). server-process registers
 * it (`setHomeRefusedHook`), so a refusal recorded after the sidecar started,
 * as by a pass still walking the store roots once the start stopped waiting,
 * stops the sidecar; this module imports nothing of server-process's. */
let homeRefusedHook: (() => void) | null = null;

/** Register what runs each time a refusal of the sidecar's start is recorded
 *  for a home (`startRefusalOfHome`), or null for nothing. server-process
 *  stops the sidecar when the refusal is for the current home. */
export function setHomeRefusedHook(hook: (() => void) | null): void {
  homeRefusedHook = hook;
}

/* Record a refusal of the sidecar's start for the home at `home`, by
 * `change`, and tell the hook (`setHomeRefusedHook`). */
function recordStartRefusal(home: string, change: (hold: HomeHold) => void): void {
  holdHome(home, change);
  homeRefusedHook?.();
}

/** Record that the pass or the Windows walk of the home at `home` found
 *  entries another account owns, named in `refusal`
 *  (`another-owner-in-home`), so the sidecar's start, the install check, the
 *  updater and the OTA UI cache refuse the home for the rest of this process
 *  (`startRefusalOfHome`), and a sidecar already running on it stops
 *  (`setHomeRefusedHook`). A pin of the home still succeeds, so sign-in and
 *  settings writes go on: nothing reads those entries. */
export function recordForeignEntries(home: string, refusal: PrivateFolderError): void {
  recordStartRefusal(home, (hold) => { hold.foreignEntries = refusal; });
}

/** The refusal of the sidecar's start from the home at `home`, or null: on
 *  Linux, a home at or below the top of a FUSE mount another account made,
 *  by the mount table read now, before any lookup of the home, or a table it
 *  can't read (`othersFuseInHomeRefusal`, `mount-table-unread`); the entries another account owns there that
 *  the pass or the Windows walk recorded in this process
 *  (`recordForeignEntries`); on Linux, the top of each FUSE mount another
 *  account made in the home, at or below `uv` included, by the mount table
 *  read now, so a mount the pass has not reached, one made after it read the
 *  table, and one at `uv` in a home whose marker shows refuse the start too;
 *  or else, on Windows, a `uv` the walk could not remove
 *  (`toolEnvironmentRefusal`). */
export function startRefusalOfHome(home: string, { platform = process.platform }: PlatformOption = {}): PrivateFolderError | null {
  const othersFuse = othersFuseInHomeRefusal(home, platform);
  // A home at or below such a top, or a link in a top's place on its way, comes first.
  if (othersFuse !== null && othersFuse.refusal !== 'another-owner-in-home') return othersFuse;
  const denied = recordedRefusalHolding(home);
  if (denied !== null) return denied;
  const hold = holdOfHome(home);
  return hold?.foreignEntries ?? othersFuse ?? hold?.toolEnvironment ?? null;
}

/* What `homeHolds` holds for the home at `home`, or null. A home that is gone
 * holds nothing. */
function holdOfHome(home: string): HomeHold | null {
  if (homeHolds.size === 0) return null;
  try {
    return homeHolds.get(fs.realpathSync.native(home)) ?? null;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) return null;
    throw err;
  }
}

/* On Windows, the walk's verdict on a home's `uv` that is still to come in
 * this process, by the home's real path: from the moment the boot step starts
 * on a home outside the profile (`restrictHomeOutsideProfile`) until its walk
 * has judged `uv`, and removed it on proven exposure, or has stopped before
 * that. The sidecar's start waits for it (`toolEnvironmentRefusal`), as
 * POSIX's start waits for the pass's verdict. */
interface ToolEnvironmentWalk {
  judged: Promise<void>;
  settle: () => void;
}

const toolEnvironmentWalks = new Map<string, ToolEnvironmentWalk>();

/* Record that the walk's verdict on `<home>/uv`, `home` a real path, is still
 * to come, and return what settles it. Settling it twice does nothing. */
function expectToolEnvironmentVerdict(home: string): () => void {
  let settle!: () => void;
  const judged = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const due: ToolEnvironmentWalk = { judged, settle };
  toolEnvironmentWalks.set(home, due);
  return () => {
    due.settle();
    if (toolEnvironmentWalks.get(home) === due) toolEnvironmentWalks.delete(home);
  };
}

/** Whether the pass or the Windows walk of the home at `home` could not remove
 *  its OTA UI cache in this process, so the window serves its bundled renderer
 *  and the updater writes nothing there for the rest of the launch. The next
 *  launch's pass, which finds no marker, removes the cache again. */
export function uiCacheIsHeld(home: string): boolean {
  return holdOfHome(home)?.uiCacheHeld ?? false;
}

/** Keep the bundled renderer until the pass has checked or removed the cache. */
export function holdUiCache(home: string): void {
  holdHome(home, (hold) => { hold.uiCacheHeld = true; });
}

function releaseUiCache(home: string): void {
  holdHome(home, (hold) => { hold.uiCacheHeld = false; });
}

/* mkdir reports EEXIST for a file at `dir`, or a link to one, and ENOENT for a
 * link that leads nowhere. Either names what holds the name: a link, where no
 * link is followed, or something that is not a folder. */
function makeFolder(dir: string, allowHomeLink: boolean): void {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  } catch (err) {
    if (!['EEXIST', 'ENOENT'].includes(errorCode(err) ?? '')) throw err;
    const named = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (named === undefined) throw err;
    if (named.isSymbolicLink()) {
      if (!allowHomeLink) throw new PrivateFolderError('link', dir, { cause: err });
    } else if (!named.isDirectory()) {
      throw new PrivateFolderError('not-a-folder', dir, { cause: err });
    }
    throw err;
  }
}

/** Pin a home, including a home intentionally relocated by a link. Project
 * directories use the no-follow leaf policy instead (`allowHomeLink: false`),
 * and a link there is refused, as is a folder there at or below the top of a
 * FUSE mount another account made (`othersFuseRefusal`), before any lookup
 * there, as Code mode's `.claude-mindshub`. A refused home (`refusalOfHome`) is
 * refused before anything else, so nothing Cowork writes afterwards goes
 * there: on Linux, a home at or below the top of a FUSE mount another
 * account made, or a link to such a place, which the mount table shows
 * before any lookup there, so boot's first pin, and the legacy migration that
 * writes into the home after it, refuse it with no pass yet; and on Windows,
 * where the pin changes no mode, a home outside the profile that another
 * account owns (`recordRefusedHome`), as POSIX's pin refuses a home another
 * account owns. A home whose one-time pass found entries another account owns
 * is pinned as any other: that refuses the sidecar's start
 * (`startRefusalOfHome`), not a settings write. */
export function pinPrivateDir(
  dir: string,
  options: PlatformOption & { allowHomeLink?: boolean; config?: boolean } = {},
): PinnedFolder {
  return pinDirectory(dir, options, () => PRIVATE_DIR_MODE);
}

function pinDirectory(
  dir: string,
  { platform = process.platform, allowHomeLink = true, config = false }: PlatformOption & { allowHomeLink?: boolean; config?: boolean },
  wantedMode: (seen: fs.Stats) => number | null,
): PinnedFolder {
  // Before any lookup of the folder, which another account's FUSE daemon would answer as it likes.
  const refused = allowHomeLink ? refusalOfHome(dir, { platform }) : othersFuseRefusal(dir, platform);
  if (refused !== null) throw refused;
  makeFolder(dir, allowHomeLink);
  if (!allowHomeLink && !fs.lstatSync(dir).isDirectory()) throw new PrivateFolderError('link', dir);
  if (platform === 'win32') return { ownershipRecorded: true, closedThisRun: false };
  const target = allowHomeLink ? fs.realpathSync(dir) : dir;
  let pinned: OwnEntryChmod;
  try {
    pinned = chmodOwnEntry(target, fs.constants.O_DIRECTORY, wantedMode, (fd) => {
      // A restart after the chmod must never mistake an old pass for this one.
      if (allowHomeLink) invalidateMarkers(fd, target, PRIVATE_MODES_MARKER, platform);
      else if (config) invalidateMarkers(fd, target, HARD_LINKS_CUT_MARKER, platform);
      else invalidateConfigMarkers(fd, target, platform);
    });
  } catch (err) {
    // Swapped for a link after the check above.
    if (errorCode(err) === 'ELOOP') throw new PrivateFolderError('link', dir, { cause: err });
    throw err;
  }
  if (pinned.ownership === 'another-owner') throw new PrivateFolderError('another-owner', target);
  return { ownershipRecorded: pinned.ownership === 'owned', closedThisRun: pinned.changed };
}

/* `/.vol/<dev>/<ino>` names an inode on a macOS volume (Darwin QA1113), or
 * null where the volume resolves no file IDs, as FAT and exFAT don't. */
function volumePath(dev: bigint, ino: bigint): string | null {
  const byId = `/.vol/${dev}/${ino}`;
  try {
    const named = fs.statSync(byId, { bigint: true });
    return named.dev === dev && named.ino === ino ? byId : null;
  } catch {
    return null;
  }
}

/* Node has no openat. Keep the directory descriptor open while resolving its
 * children through procfs (Linux) or the volume's file ID (macOS). A volume
 * that resolves no file IDs is reached by `logical`, the folder's path, once
 * lstat shows that path still names the open folder; the caller then opens
 * each child with O_NOFOLLOW and checks its identity as everywhere else. */
function openDirectoryPath(fd: number, logical: string): string {
  if (process.platform === 'linux') return `/proc/self/fd/${fd}`;
  const open = fs.fstatSync(fd, { bigint: true });
  const byId = volumePath(open.dev, open.ino);
  if (byId !== null) return byId;
  const named = fs.lstatSync(logical, { bigint: true });
  if (named.isSymbolicLink() || named.dev !== open.dev || named.ino !== open.ino) throw new ChangedWhileChecked(logical);
  return logical;
}

/* Throws ENAMETOOLONG where the caller would reach `rest`, below the open
 * folder at `anchor`, by a path the kernel cuts short or refuses. Before
 * macOS 27, the kernel resolves `/.vol/<dev>/<ino>/<rest>` by joining
 * `/<rest>` to the folder's real path with strlcat at PATH_MAX (xnu's
 * vfs_getrealpath). It fails with ENAMETOOLONG only when the result is longer
 * than 1,024 bytes. A result of exactly 1,024 bytes, one more than PATH_MAX
 * holds with its NUL, passes cut short by its last byte, so the lookup reaches
 * another entry, or none. This looks up `<anchor>//<rest>`, whose result is
 * one byte longer, so there it throws exactly when the real path of `rest` is
 * 1,024 bytes or longer. macOS 27 looks `rest` up from the folder itself and
 * cuts nothing. Every macOS kernel refuses a path of 1,024 bytes or longer as
 * it is passed in, before any lookup. So this also throws when
 * `<anchor>/<rest>` is exactly 1,023 bytes, since its own path is then 1,024
 * bytes. On macOS 27 that is the only path it refuses that the caller could
 * use; a longer one fails the caller's own lookup anyway. `anchor` may also
 * be a path below a folder's file ID: the kernel joins everything after the
 * inode digits the same way. Any other
 * anchor is a path the kernel reads as given: Linux's `/proc/self/fd/<fd>`,
 * or a folder's own path on a volume that resolves no file IDs. */
function throwIfPastPathMax(anchor: string, rest: string): void {
  if (!anchor.startsWith('/.vol/')) return;
  try {
    fs.lstatSync(`${anchor}//${rest}`);
  } catch (err) {
    if (errorCode(err) === 'ENAMETOOLONG') throw err;
  }
}

/* Remove both possible receipts before closing an open directory. Do not
 * remove unrelated entries, links or another account's files. If we cannot
 * invalidate a receipt, leave the mode unchanged so the next pin retries. */
function invalidateMarkers(fd: number, dir: string, marker: string, platform: NodeJS.Platform): void {
  const anchor = openDirectoryPath(fd, dir);
  let removed = false;
  for (const name of markerNames(marker)) {
    const refused = othersFuseRefusal(path.join(dir, name), platform);
    if (refused) throw refused;
    throwIfPastPathMax(anchor, name);
    const file = path.join(anchor, name);
    const seen = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (!seen?.isFile() || seen.uid !== BigInt(currentUid()) || seen.size > BigInt(MARKER_MAX_BYTES)) continue;
    const receipt = fs.openSync(file, openNoFollowFlags(0));
    try {
      const open = fs.fstatSync(receipt, { bigint: true });
      if (open.dev !== seen.dev || open.ino !== seen.ino) throw new ChangedWhileChecked(file);
      const buffer = Buffer.alloc(MARKER_MAX_BYTES);
      if (!isMarkerBody(buffer.subarray(0, fs.readSync(receipt, buffer)).toString('utf8'))) continue;
      fs.unlinkSync(file);
      removed = true;
    } finally {
      fs.closeSync(receipt);
    }
  }
  if (removed) fs.fsyncSync(fd);
}

function invalidateConfigMarkers(fd: number, dir: string, platform: NodeJS.Platform): void {
  const logical = path.join(dir, 'config');
  const refused = othersFuseRefusal(logical, platform);
  if (refused) throw refused;
  const anchor = openDirectoryPath(fd, dir);
  throwIfPastPathMax(anchor, 'config');
  const entry = path.join(anchor, 'config');
  const seen = fs.lstatSync(entry, { throwIfNoEntry: false });
  if (!seen?.isDirectory() || seen.uid !== currentUid()) return;
  const config = fs.openSync(entry, openNoFollowFlags(fs.constants.O_DIRECTORY));
  try {
    const open = fs.fstatSync(config);
    if (open.dev !== seen.dev || open.ino !== seen.ino) throw new ChangedWhileChecked(logical);
    invalidateMarkers(config, logical, HARD_LINKS_CUT_MARKER, platform);
  } finally {
    fs.closeSync(config);
  }
}

function mkdirIfMissing(dir: string): void {
  try {
    fs.mkdirSync(dir, { mode: PRIVATE_DIR_MODE });
  } catch (err) {
    if (errorCode(err) !== 'EEXIST') throw err;
  }
}

/* Both the boot scan and the active-account writer must validate the container.
 * A directory entry under a linked or mounted accounts container can look like
 * a normal account folder while referring to an unrelated volume or tree.
 * Before macOS 27, a container whose real path is 1,024 bytes or longer fails
 * with ENAMETOOLONG before it is made or opened (`throwIfPastPathMax`), and so
 * does an account root that `visit` reaches below it, so the kernel never
 * reaches either by a name cut short. */
function withAccountContainer(home: string, create: boolean, visit: (dir: string, device: number, mount: string | null) => void): void {
  const realHome = fs.realpathSync(home);
  const root = fs.openSync(realHome, openNoFollowFlags(fs.constants.O_DIRECTORY));
  try {
    const homeStat = fs.fstatSync(root);
    if (folderOwnership(root, realHome, homeStat) === 'another-owner') throw new Error('Another account owns the home');
    const logicalContainer = path.join(realHome, ACCOUNTS_DIR);
    const homeAnchor = openDirectoryPath(root, realHome);
    throwIfPastPathMax(homeAnchor, ACCOUNTS_DIR);
    const container = path.join(homeAnchor, ACCOUNTS_DIR);
    if (create) mkdirIfMissing(container);
    let accounts: number;
    try {
      accounts = fs.openSync(container, openNoFollowFlags(fs.constants.O_DIRECTORY));
    } catch (err) {
      if (!create && errorCode(err) === 'ENOENT') return;
      throw err;
    }
    try {
      const seen = fs.fstatSync(accounts);
      if (seen.dev !== homeStat.dev || seen.uid !== homeStat.uid) throw new Error('Unexpected accounts directory');
      const mount = directoryMountIdSync(root);
      checkAccountMount(mount, accounts);
      visit(openDirectoryPath(accounts, logicalContainer), seen.dev, mount);
    } finally {
      fs.closeSync(accounts);
    }
  } finally {
    fs.closeSync(root);
  }
}

/* Same-device bind mounts are separate mounts. As in directoryMountId,
 * only missing metadata permits falling back to the device comparison. */
function directoryMountIdSync(fd: number): string | null {
  if (process.platform !== 'linux') return null;
  try {
    return /^mnt_id:\s*(\d+)$/m.exec(fs.readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'))?.[1] ?? null;
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null;
    throw err;
  }
}

function checkAccountMount(mount: string | null, fd: number): void {
  const found = directoryMountIdSync(fd);
  if (mount !== null && found !== null && mount !== found) throw new Error('Account directory is on another mount');
}

function pinAccountRoot(dir: string, device: number, mount: string | null): void {
  const { ownership } = chmodOwnEntry(dir, fs.constants.O_DIRECTORY, (seen, fd) => {
    checkAccountMount(mount, fd);
    if (seen.dev !== device) throw new Error('Account root is on another device');
    return PRIVATE_DIR_MODE;
  });
  if (ownership === 'another-owner') throw new Error('Another account owns the account root');
}

export function pinAccountRoots(home: string, { platform = process.platform }: PlatformOption = {}): void {
  if (platform === 'win32') return;
  withAccountContainer(home, false, (dir, device, mount) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        throwIfPastPathMax(dir, entry.name);
        pinAccountRoot(path.join(dir, entry.name), device, mount);
      } catch (err) {
        diagnostic(LOGGER, 'WARNING', 'private_files_could_not_pin_account_root', '[private-files] could not pin an account root', err);
      }
    }
  });
}

/* The accounts folders and account roots outside the profile that the Windows
 * home walk (`walkHomeOnWindows`) did not find to be the user's,
 * Administrators' or SYSTEM's, a junction or symbolic link of another
 * account's included, by their name under the home's real path, with the
 * identity each had then. The walk leaves such a root where it is and refuses
 * the home, so a root that still names that identity is another account's. */
const accountRootsNotTheUsers = new Map<string, string>();

export function createPrivateAccountRoot(home: string, name: string): void {
  if (process.platform === 'win32') {
    const accounts = path.join(home, ACCOUNTS_DIR);
    if (accountRootsNotTheUsers.size > 0) {
      // Check the container by its name in the real home, before following
      // a junction or creating anything below it.
      const container = path.join(fs.realpathSync.native(home), ACCOUNTS_DIR);
      if (recordedRefusalHolding(container)) throw new Error('Another account owns the accounts directory');
    }
    mkdirIfMissing(accounts);
    if (!fs.lstatSync(accounts).isDirectory()) throw new Error('Expected a real accounts directory');
    const root = path.join(accounts, name);
    mkdirIfMissing(root);
    if (!fs.lstatSync(root).isDirectory()) throw new Error('Expected a real account root');
    // As POSIX's pin refuses one (`pinAccountRoot`).
    if (accountRootsNotTheUsers.size > 0) {
      // By its name under the folder's real path, as the walk recorded it, so a junction left there is refused too.
      const named = path.join(fs.realpathSync.native(accounts), name);
      if (accountRootsNotTheUsers.get(named) === entryIdentity(named)) throw new Error('Another account owns the account root');
    }
    return;
  }
  withAccountContainer(home, true, (dir, device, mount) => {
    throwIfPastPathMax(dir, name);
    const root = path.join(dir, name);
    mkdirIfMissing(root);
    pinAccountRoot(root, device, mount);
  });
}

/**
 * Strip the group and other bits from the legacy `~/.anton` folder and its
 * `.env`, under the pass's rules: only what this user owns, never through a
 * link at the `.env`, and never in place for a `.env` with another name, which
 * gets its own copy instead (`rewroteSharedEnv`). A `~/.anton` that links to a
 * folder this user owns is followed, as anton follows it, and that folder is
 * tightened. A link to another account's folder, or a folder another account
 * owns, is left alone with a warning, and so is one at or below the top of a
 * FUSE mount another account made, found from the Linux mount table before
 * any lookup there (`othersFuseRefusal`), whose daemon would answer each
 * lookup and get each change. Where that table can't be read, it throws
 * `mount-table-unread` and changes nothing, and the migration goes on
 * without it (`migrateLegacyHomeInto`). Runs before the migration copies
 * that `.env`, so a copy of a 0644 file never starts out readable by others.
 * Nothing on Windows.
 *
 * Returns the folder it tightened, which gets the one-time hard-link cut. A
 * `.env` another account owns is left as it is too, with a warning, and the
 * result says so, so the migration never imports it. A `.env` root owns, as
 * running anton with sudo leaves it, is left as it is, since the user can't
 * change its mode, and the import's read judges it (`readOwnFile`).
 */
export function tightenLegacyHome(legacyHome: string, { platform = process.platform }: PlatformOption = {}): TightenedLegacyHome {
  const nothing: TightenedLegacyHome = { folder: null, envOwnedByAnotherAccount: false };
  if (platform === 'win32') return nothing;
  const tighten = (entry: string, flags: number, isRightType: (seen: fs.Stats) => boolean): Ownership | null => {
    try {
      return chmodOwnEntry(entry, flags, (seen) => (isRightType(seen) ? stripGroupAndOther(seen.mode) : null),
        flags === fs.constants.O_DIRECTORY ? (fd) => invalidateMarkers(fd, entry, HARD_LINKS_CUT_MARKER, platform) : undefined).ownership;
    } catch (err) {
      // Absent, a link (ELOOP), or not a folder (ENOTDIR): nothing to tighten.
      if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(errorCode(err) ?? '')) return null;
      throw err;
    }
  };
  const leaveForeign = () => {
    diagnostic(LOGGER, 'WARNING', 'private_files_left_a_legacy_home_another_account_owns', '[private-files] left a legacy home another account owns as it is');
    return nothing;
  };
  const othersFuse = othersFuseRefusal(legacyHome, platform);
  if (othersFuse?.refusal === 'mount-table-unread') throw othersFuse;
  if (othersFuse !== null) return leaveForeign();
  let folder = legacyHome;
  let link: fs.Stats;
  try {
    link = fs.lstatSync(legacyHome);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return nothing;
    throw err;
  }
  if (link.isSymbolicLink()) {
    if (link.uid !== currentUid()) return leaveForeign();
    try {
      folder = fs.realpathSync(legacyHome);
    } catch (err) {
      // A link to nothing, or through a loop.
      if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(errorCode(err) ?? '')) return nothing;
      throw err;
    }
  }
  const ownership = tighten(folder, fs.constants.O_DIRECTORY, (seen) => seen.isDirectory());
  if (ownership === 'another-owner') return leaveForeign();
  if (ownership !== 'owned') return nothing;
  const env = path.join(folder, '.env');
  if (rewroteSharedEnv(env)) return { folder, envOwnedByAnotherAccount: false };
  // Root's `.env`, as running anton with sudo leaves it, is the import's read to judge (`readOwnFile`'s `inAntonHome`).
  if (fs.lstatSync(env, { bigint: true, throwIfNoEntry: false })?.uid === ROOT_UID) return { folder, envOwnedByAnotherAccount: false };
  if (tighten(env, 0, (seen) => seen.isFile() && seen.nlink === 1) !== 'another-owner') return { folder, envOwnedByAnotherAccount: false };
  diagnostic(LOGGER, 'WARNING', 'private_files_left_a_legacy_env_another_account_owns', '[private-files] left a legacy .env another account owns as it is; it is not imported');
  return { folder, envOwnedByAnotherAccount: true };
}

/* A legacy `.env` of the user's with another name shares its mode with that
 * name, which can sit outside `~/.anton`, so when it grants group or other
 * bits it gets its own copy of the same bytes, without them, renamed over it
 * (`rewriteAsSingleName`), and that name keeps the old file and its mode.
 * Where Linux protects hard links, the hard-link cut leaves such a file, as
 * only the user can have linked it, so this runs whatever the setting. One
 * its owner can't read stays as it is. Returns whether it rewrote it. */
function rewroteSharedEnv(env: string): boolean {
  let seen: fs.BigIntStats;
  try {
    seen = fs.lstatSync(env, { bigint: true });
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return false;
    throw err;
  }
  const mode = Number(seen.mode) & MODE_BITS;
  if (!seen.isFile() || seen.nlink === 1n || seen.uid !== BigInt(currentUid())) return false;
  if ((mode & GROUP_AND_OTHER) === 0 || (mode & OWNER_READ) === 0) return false;
  rewriteAsSingleName(env, seen, stripGroupAndOther(mode));
  return true;
}

/** What `tightenLegacyHome` found. */
export interface TightenedLegacyHome {
  /** The folder it tightened, which gets the one-time hard-link cut
   *  (`cutForeignHardLinksOnce`), or null. */
  folder: string | null;
  /** Another account owns the `.env` in that folder, so the migration never
   *  imports it. */
  envOwnedByAnotherAccount: boolean;
}

/** What `readOwnFile` found: the file's bytes, no file at that name, a
 *  leftover of root's in the user's `~/.anton` that it passed over
 *  (`roots-unreadable`): a file root made that the user can't read or that
 *  its group or others can write, or root's or an administrator's link whose
 *  resolution it passed over (`resolveRootsLink`); or why it was not read. */
export type OwnFileRead =
  | { kind: 'read'; data: Buffer }
  | { kind: 'absent' }
  | { kind: 'roots-unreadable' }
  | { kind: 'refused'; refusal: Extract<PrivateFolderRefusal, 'link' | 'another-owner' | 'owner-unreadable'> };

/**
 * Read `file`, from a folder another account may have written under an older
 * build, only when it is a regular file the user owns. A link is never
 * followed, and refused; so is a file another account owns. A name that holds
 * anything but a regular file the user owns throws, as a read of it would.
 *
 * On POSIX the file is opened without following a link, and its owner is read
 * from that descriptor, so what is read is what was checked: the owner must be
 * this process's uid. Where the folder records no owner (`folderRecordsOwners`),
 * every file reports the same foreign one, so no owner is compared there, as
 * `readOwnTextFileSync` and cowork-server's `env_file_may_be_read` compare
 * none. With `inAntonHome`, for a file directly in the legacy `~/.anton`, a
 * file root owns there counts as the user's when root made it, as running
 * anton with sudo leaves one, and the user can read it, by the bits and the
 * kernel, and neither its group nor others can write it, as anton and
 * cowork-server take it (`rootsFileInAntonHome`). One root made that the user
 * can't read, or that its group or others can write, is `roots-unreadable`:
 * nothing from it is read. A link there is read only when it has one name, in
 * the user's own folder: the user's own link when it leads to the user's own
 * regular file, as anton and cowork-server read it, and root's or an
 * administrator's link by its resolution (`resolveRootsLink`): kept, it is
 * opened, following the link, and read only when the descriptor is the entry
 * the resolution reached; passed over, it is `roots-unreadable`; refused, it
 * is `another-owner`, with a warning that gives recovery advice and says to
 * delete the link (`warnRootsLeftover`). A link there that leads to a folder,
 * or to anything else but a regular file, is refused as a link, so the import
 * goes on; so is the user's own link the kernel can't follow to the end, and
 * the user's own link to nothing is `absent` (`readLinkInAntonHome`).
 *
 * Before any lookup of `file`, a file at or below the top of a FUSE mount
 * another account made, on Linux, by the mount table, and a file in a home
 * this process refused, on Windows one outside the profile that another
 * account owns, is `another-owner` (`refusalOfFileAt`): that account's
 * daemon would serve what it likes there, under whatever owner it reports.
 * Where the mount table can't be read, it rejects with `OwnerUnread` and
 * reads nothing (`readerRefusalAt`).
 *
 * On Windows, where Node's open follows a link, the name must lstat as a
 * regular file. Inside the profile, whose list admits only the user, SYSTEM
 * and Administrators, no other account can have written it, so it is read
 * with no owner read, as `restrictHomeOutsideProfile` leaves a home there to
 * the profile's list. Anywhere else it is held open with share mode 0
 * (`heldExclusively`), so no one can rename or delete it, while its owner is
 * read by path, as every owner is (`readWindowsOwners`), and the name must
 * still name the held file when the read is done. The owner must be the user,
 * Administrators or SYSTEM (`isAcceptedOwner`). A file whose owner Windows
 * won't show the user is refused as possibly another account's. An owner read
 * Windows can't run rejects with `CheckIncomplete`, and a file swapped while
 * its owner is read with `ChangedWhileChecked`. `profile` is an option only so
 * tests can name one.
 */
export async function readOwnFile(
  file: string,
  { platform = process.platform, profile = os.homedir(), inAntonHome = false }: PlatformOption & { profile?: string; inAntonHome?: boolean } = {},
): Promise<OwnFileRead> {
  // Before any lookup of the file, which that account's daemon would answer as it likes.
  const met = readerRefusalAt(file, platform, inAntonHome);
  if (met === 'another-owner') return { kind: 'refused', refusal: 'another-owner' };
  if (met === 'others-link') return { kind: 'refused', refusal: 'link' };
  if (platform === 'win32') return readOwnFileOnWindows(file, profile);
  let fd: number;
  try {
    fd = fs.openSync(file, openNoFollowFlags(0));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'absent' };
    if (errorCode(err) === 'ELOOP') return inAntonHome ? readLinkInAntonHome(file, platform) : { kind: 'refused', refusal: 'link' };
    // The kernel keeps the user out, whatever root's modes say.
    if (errorCode(err) === 'EACCES' && inAntonHome) {
      const seen = fs.lstatSync(file, { bigint: true });
      if (seen.uid === ROOT_UID) return rootsFileInAntonHome(file, seen, await hardLinksAreProtected()) === 'another-owner' ? { kind: 'refused', refusal: 'another-owner' } : { kind: 'roots-unreadable' };
    }
    throw err;
  }
  try {
    const seen = fs.fstatSync(fd, { bigint: true });
    if (seen.uid !== BigInt(currentUid())) {
      const taken = inAntonHome ? rootsFileInAntonHome(file, seen, await hardLinksAreProtected()) : 'another-owner';
      if (taken === 'roots-unreadable') return { kind: 'roots-unreadable' };
      if (taken === 'another-owner' && folderRecordsOwners(path.dirname(file))) return { kind: 'refused', refusal: 'another-owner' };
    }
    if (!seen.isFile()) throw new Error(`${file} is not a regular file`);
    return { kind: 'read', data: fs.readFileSync(fd) };
  } finally {
    fs.closeSync(fd);
  }
}

/* `readOwnFile` of the link at `file`, directly in the legacy `~/.anton`,
 * which its no-follow open found (ELOOP), as `readOwnFile` says: only a link
 * with one name in a folder the user owns is read, the user's own when it
 * leads to the user's own regular file, and root's or an administrator's by
 * its resolution (`resolveRootsLink`). A link that leads to a folder, or to
 * anything else but a regular file, is refused as a link (`readThroughLink`).
 * The user's own link to nothing is `absent`, and one the kernel can't follow
 * to the end is refused as a link. Root's or an administrator's link the
 * resolution kept that the kernel then can't follow is `roots-unreadable`, as
 * past macOS's 32 links, where the resolution follows 40, and one that leads
 * nowhere by the time it is opened changed while it was checked
 * (`ChangedWhileChecked`). `platform` picks how the account directory is
 * read, when the resolution needs it. */
async function readLinkInAntonHome(file: string, platform: NodeJS.Platform): Promise<OwnFileRead> {
  const uid = BigInt(currentUid());
  const named = fs.lstatSync(file, { bigint: true });
  if (!named.isSymbolicLink()) throw new ChangedWhileChecked(file);
  // The kernel's own resolution: Node's JS realpath folds a `..` in a link's text away before it follows that link.
  const folder = fs.realpathSync.native(path.dirname(file));
  if (named.nlink !== 1n || fs.statSync(folder, { bigint: true }).uid !== uid) return { kind: 'refused', refusal: 'link' };
  if (named.uid === uid) {
    return readThroughLink(
      file,
      (opened) => (opened.uid === uid ? 'read' : { kind: 'refused', refusal: 'another-owner' }),
      (why) => (why === 'missing' ? { kind: 'absent' } : { kind: 'refused', refusal: 'link' }),
    );
  }
  const directory = directoryOnce(platform);
  if (named.uid !== ROOT_UID && !countsLikeRoot(named.uid, await directory())) return { kind: 'refused', refusal: 'link' };
  const taken = await resolveRootsLink(file, folder, uid, directory);
  if (taken.kind === 'passed-over') return { kind: 'roots-unreadable' };
  if (taken.kind === 'refused') {
    warnRootsLeftover(file, 'roots-link-refused');
    return { kind: 'refused', refusal: 'another-owner' };
  }
  return readThroughLink(
    file,
    (opened) => {
      if (opened.dev !== taken.seen.dev || opened.ino !== taken.seen.ino) throw new ChangedWhileChecked(file);
      return 'read';
    },
    (why) => {
      if (why === 'missing') throw new ChangedWhileChecked(file);
      return { kind: 'roots-unreadable' };
    },
  );
}

/* Why an open that follows a link at its name did not reach what it leads
 * to: nothing is there (`missing`: ENOENT or ENOTDIR), more links than the
 * kernel follows (`too-many-links`: ELOOP), or the kernel keeps the user out
 * (`denied`: `DENIED_CODES`). */
type UnopenedLink = 'missing' | 'too-many-links' | 'denied';

function unopenedLink(err: unknown): UnopenedLink | null {
  const code = errorCode(err) ?? '';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
  if (code === 'ELOOP') return 'too-many-links';
  return DENIED_CODES.has(code) ? 'denied' : null;
}

/* Open `file`, following a link at its name, and read it when `judge` says
 * `read` of what the descriptor shows, or return what `judge` returns. A name
 * that leads to anything but a regular file, such as a folder, is refused as
 * a link. An open that does not reach what the link leads to returns what
 * `unopened` says for why (`UnopenedLink`); any other error throws. */
function readThroughLink(file: string, judge: (opened: fs.BigIntStats) => 'read' | OwnFileRead, unopened: (why: UnopenedLink) => OwnFileRead): OwnFileRead {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch (err) {
    const why = unopenedLink(err);
    if (why === null) throw err;
    return unopened(why);
  }
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    const judged = judge(opened);
    if (judged !== 'read') return judged;
    if (!opened.isFile()) return { kind: 'refused', refusal: 'link' };
    return { kind: 'read', data: fs.readFileSync(fd) };
  } finally {
    fs.closeSync(fd);
  }
}

/* The warning for root's leftover at `file`, directly in the legacy
 * `~/.anton`, that a reader did not read: one it passed over (`roots-unread`),
 * a file of root's the user can't read or whose group or others can write
 * it, or root's or an administrator's link that leads to such an entry, to
 * no file, or nowhere (`resolveRootsLink`), and root's or
 * an administrator's link it refused (`roots-link-refused`), which may require administrator help. */
function warnRootsLeftover(file: string, taken: 'roots-unread' | 'roots-link-refused'): void {
  if (taken === 'roots-unread') {
    diagnostic(LOGGER, 'WARNING', 'private_files_did_not_read_a_leftover_root_owns_in_the_legacy_home', `[private-files] did not read an entry in ~/.anton that root or an administrator owns, as running anton with sudo can leave one, since you can’t read it or what it leads to, its group or others can write it, or it leads to no file. Ask an administrator to check this entry before replacing it`, { entry: path.basename(file) });
  } else {
    diagnostic(LOGGER, 'WARNING', 'private_files_did_not_read_a_link_root_owns_in_the_legacy_home', `[private-files] did not read a link in ~/.anton that root or an administrator owns, since it leads through a folder another account can write, or to another account’s entry. Ask an administrator to remove the link without following it`, { entry: path.basename(file) });
  }
}

/* How `readOwnFile` takes `file`, a file directly in the legacy `~/.anton`
 * that another account owns, by `seen`, the descriptor it opened without
 * following a link, or the file's own lstat where the kernel refused that
 * open. Running anton with sudo leaves files root owns there, and root can
 * already read every file, so a regular file root owns with one name, or with
 * a second name only the user can have made (`isOwnHardLink`), in a folder the
 * user owns, counts as the user's when the user can read it and neither its
 * group nor others can write it (`the-users`), and is `roots-unreadable`
 * when not (`rootMade`). A caller that opened it has the
 * kernel's answer too. Anything else is another
 * account's: a file root owns with another name, which any account can give
 * root's file on macOS, anything but a regular file, and any file in a folder
 * that isn't the user's. anton's `_root_made` and cowork-server's
 * `_roots_file_in_the_anton_home` take a file there by the same rule.
 * `hardLinksProtected` is Linux's setting (`hardLinksAreProtected`). */
function rootsFileInAntonHome(file: string, seen: fs.BigIntStats, hardLinksProtected: boolean): 'the-users' | 'roots-unreadable' | 'another-owner' {
  if (seen.uid !== ROOT_UID || !seen.isFile() || fs.statSync(path.dirname(file), { bigint: true }).uid !== BigInt(currentUid())) return 'another-owner';
  const made = rootMade(seen, hardLinksProtected);
  if (made === 'kept') return 'the-users';
  return made === 'passed-over' ? 'roots-unreadable' : 'another-owner';
}

/* Whether the folder at `dir` records owners, by the owner probe
 * (`folderOwnership`), once per folder in this process. Asked only when an
 * entry in it reports a foreign owner. */
const foldersRecordOwners = new Map<string, boolean>();

function folderRecordsOwners(dir: string): boolean {
  const real = fs.realpathSync(dir);
  let known = foldersRecordOwners.get(real);
  if (known === undefined) {
    const fd = fs.openSync(real, openNoFollowFlags(fs.constants.O_DIRECTORY));
    try {
      known = folderOwnership(fd, real, fs.fstatSync(fd)) !== 'not-recorded';
    } finally {
      fs.closeSync(fd);
    }
    foldersRecordOwners.set(real, known);
  }
  return known;
}

/* The entries of the Cowork homes outside the profile that the Windows home
 * walk (`walkHomeOnWindows`) found are another account's, a link of another
 * account's included, by their path under the home's real path, with the
 * identity each had then. The walk leaves each where it is and refuses the
 * home. A name that holds another file since, such as the one the user's next
 * write renames over it, no longer matches. */
const judgedNotTheUsers = new Map<string, string>();

/* The real paths of the Cowork homes outside the profile that the Windows home
 * walk checked in this process: it walked the whole home and recorded its
 * marker, it found the marker counting, or the volume records no owner. Until
 * a home is here, a file in it is read only once its own owner read accepts
 * it (`readOwnerCheckedFileSync`), unless the owner read can't run here at
 * all (`ownerReadsUnavailable`). */
const homesWalked = new Set<string>();

/* Whether this process found that Windows won't run the owner read at all, as
 * where AppLocker blocks PowerShell (`ownerReadsCannotRun`). Each Cowork home
 * outside the profile is then used as Cowork uses a volume with no access
 * lists: with no owner read, no list and no walk, its files are read and
 * written as they are. */
let ownerReadsUnavailable = false;

/* Asked once an owner read has failed: whether the owner read can't run here
 * at all. whoami, by its System32 path, must report the user's SID, and
 * Windows PowerShell must answer a property read in a language mode the owner
 * read runs in, Full or Constrained Language. Where both run, the failure was
 * transient, as a PowerShell run past its time limit is, and the file it was
 * for stays unread (`OwnerUnread`). A whoami or PowerShell run past its own
 * time limit, as on a machine too busy to answer either in time, counts as
 * transient too: execFileSync reports it as `ETIMEDOUT`. Only a run Windows
 * refuses, as where AppLocker blocks PowerShell, or
 * a language mode the owner read can't run in means they can't, and that
 * holds for the rest of the process, with one warning that says what it
 * means and what to do. */
function ownerReadsCannotRun(): boolean {
  if (ownerReadsUnavailable) return true;
  try {
    readUserSidSync();
    const mode = runPowerShellSync(LANGUAGE_MODE_SCRIPT, {}, POWERSHELL_LIMITS).trim();
    if (mode !== 'NoLanguage' && mode !== 'RestrictedLanguage') return false;
  } catch (err) {
    // AppLocker policy rejection is persistent. Other errors can be temporary.
    if (errorCode(err) !== 'EACCES' && errorCode(err) !== 'EPERM') return false;
  }
  ownerReadsUnavailable = true;
  diagnostic(LOGGER, 'WARNING', 'private_files_uses_homes_outside_the_profile_as_they_are_where_windows_wont_run_the_owner_read', '[private-files] Windows does not let Cowork run its owner check, as where AppLocker blocks PowerShell, so Cowork uses a Cowork home outside your user profile as it is, and another account may be able to read and change it. Keep the Cowork home inside your user profile, or ask your administrator to allow Windows PowerShell');
  return true;
}

/* What the owner read of a file in a Windows home the walk has not checked
 * said (`readOwnerCheckedFileSync`): its owner is the user, Administrators or
 * SYSTEM; it is anyone else, or Windows would not say; or the owner read
 * failed while PowerShell itself runs, as one past its time limit does
 * (`ownerReadsCannotRun`). By the file's path
 * under its folder's real path, with the identity the file had then, so each
 * file costs one owner read, and a file renamed over the name is read again. */
type OwnerReadBeforeWalk = 'accepted' | 'refused' | 'unread';
const ownersReadBeforeWalk = new Map<string, { identity: string; read: OwnerReadBeforeWalk }>();

function entryIdentity(entry: string): string | null {
  const seen = fs.lstatSync(entry, { bigint: true, throwIfNoEntry: false });
  return seen === undefined ? null : `${seen.dev}:${seen.ino}`;
}

/* Whether `file` still names an entry the Windows home walk found is not the
 * user's. Asked by the name under its folder's real path. */
function judgedNotTheUsersOnWindows(file: string): boolean {
  if (judgedNotTheUsers.size === 0) return false;
  const named = path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file));
  const judged = judgedNotTheUsers.get(named);
  return judged !== undefined && judged === entryIdentity(named);
}

/* Whose file `readOwnFileSync` takes the file open at `fd`, reached at
 * `file`, for: the user's (`the-users`), or another account's
 * (`another-accounts`), by the descriptor's owner and the owner of a link at
 * `file`, where the folder records owners. With `inAntonHome`, for a file
 * directly in the legacy `~/.anton`, root's leftover there is taken as
 * `rootsLeftoverInAntonHomeSync` takes it: the user's, passed over
 * (`roots-unread`) or refused (`roots-link-refused`). `platform` picks how
 * the account directory is read, when a root link's resolution needs it. */
function posixOwnerOf(file: string, fd: number, inAntonHome: boolean, platform: NodeJS.Platform): 'the-users' | 'another-accounts' | RootsLeftover {
  const uid = BigInt(currentUid());
  const named = fs.lstatSync(file, { bigint: true });
  const opened = fs.fstatSync(fd, { bigint: true });
  if (opened.uid === uid && (!named.isSymbolicLink() || named.uid === uid)) return 'the-users';
  const leftover = inAntonHome ? rootsLeftoverInAntonHomeSync(file, named, opened, platform) : null;
  if (leftover !== null) return leftover;
  return folderRecordsOwners(path.dirname(file)) ? 'another-accounts' : 'the-users';
}

/* What a reader that must answer at once does with root's leftover in the
 * legacy `~/.anton` (`rootsLeftoverInAntonHomeSync`): read it as the user's,
 * pass it over (`roots-unread`), or refuse root's or an administrator's link
 * (`roots-link-refused`). */
type RootsLeftover = 'the-users' | 'roots-unread' | 'roots-link-refused';

/* How a reader that must answer at once takes root's leftover at `file`,
 * directly in the legacy `~/.anton`, by `named`, its own lstat, or null for
 * anything else: root's regular file there (`rootsFileInAntonHome`),
 * and a link with one name that root or an administrator owns, in a folder
 * the user owns, by its resolution (`resolveRootsLinkSync`). `opened` is
 * what the open that followed the name found, which must be the entry the
 * rule took, or null where the kernel refused that open, so nothing is read.
 * The account directory, read only when an administrator's link or a
 * resolution needs it, is read as `platform` reads it. */
function rootsLeftoverInAntonHomeSync(file: string, named: fs.BigIntStats, opened: fs.BigIntStats | null, platform: NodeJS.Platform): RootsLeftover | null {
  const uid = BigInt(currentUid());
  if (!named.isSymbolicLink()) {
    if (named.uid !== ROOT_UID || (opened !== null && (opened.dev !== named.dev || opened.ino !== named.ino))) return null;
    const made = rootsFileInAntonHome(file, opened ?? named, hardLinksAreProtectedSync());
    if (made === 'another-owner') return null;
    return made === 'the-users' && opened !== null ? 'the-users' : 'roots-unread';
  }
  // The kernel's own resolution: Node's JS realpath folds a `..` in a link's text away before it follows that link.
  const folder = fs.realpathSync.native(path.dirname(file));
  if (named.nlink !== 1n || named.uid === uid || fs.statSync(folder, { bigint: true }).uid !== uid) return null;
  const directory = directoryOnceSync(platform);
  if (named.uid !== ROOT_UID && !countsLikeRoot(named.uid, directory())) return null;
  const taken = resolveRootsLinkSync(file, folder, uid, directory);
  if (taken.kind === 'refused') return 'roots-link-refused';
  if (taken.kind === 'passed-over' || opened === null) return 'roots-unread';
  if (opened.dev !== taken.seen.dev || opened.ino !== taken.seen.ino) throw new ChangedWhileChecked(file);
  return 'the-users';
}

/**
 * The bytes of `file`, a file Cowork keeps in a home or an account root, or
 * null when there is none. Another account could write the home under an
 * older build, so a file another account owns is skipped as if it were not
 * there, with a warning, and so is a link another account owns or one that
 * leads to another account's file. The next write then replaces it
 * (`writePrivateFileSync`, `writeEnvFileAtomic`). The user's own link to the
 * user's own file is read, as before. The owner compared is that of the
 * descriptor read. Where the folder records no owner (`folderOwnership`'s
 * probe), every file reports the same foreign one, so no owner is compared.
 * With `inAntonHome`, for the legacy `~/.anton/.env`, root's file there counts
 * as the user's when root made it, the user can read it and neither its group
 * nor others can write it, and root's or an administrator's link with one
 * name counts by its resolution, as anton and cowork-server read them
 * (`rootsLeftoverInAntonHomeSync`). A leftover of root's it doesn't take,
 * the kernel's refusal to open it included, reads as none, with a warning
 * that gives recovery advice (`warnRootsLeftover`). Before any lookup of
 * `file`, a file at or below the top of a FUSE mount another account made,
 * on Linux, by the mount table, and a file in a home this process refused,
 * on Windows one outside the profile that another account owns, reads as
 * none, with the warning for another account's file (`refusalOfFileAt`):
 * that account's daemon would serve what it likes there, under whatever
 * owner it reports, and no write goes there either. Where the mount table
 * can't be read, it throws `OwnerUnread` and reads nothing, so a caller
 * that would write back a change merged into the file writes nothing
 * (`readerRefusalAt`).
 *
 * On Windows the profile's list keeps other accounts out of a home inside it,
 * so a file there is read as it is. A home outside it gets the owner-only list
 * at boot, and then one walk names every entry whose owner is not the user,
 * Administrators or SYSTEM, and every junction and symbolic link of another
 * account's, and refuses the home (`walkHomeOnWindows`). Once that walk has
 * checked the home in this process, or found its marker counting, a file it
 * found is not the user's is skipped while its name still holds that same
 * entry. Boot waits for the active home before loading tokens. Any direct
 * read before the walk checks the file's owner (`readOwnerCheckedFileSync`):
 * the home may still be as open as an older build left it. A file whose owner
 * read fails while PowerShell itself runs, as one past its time limit does,
 * may be the user's own, so it throws `OwnerUnread` rather than read as none:
 * a caller that only reads it takes it as none, and one that merges a change
 * into it and writes the result back writes nothing, so the user's file stays
 * as it is. Where Windows won't run the owner read at all, as where AppLocker
 * blocks PowerShell (`ownerReadsCannotRun`), no owner read, list or walk can
 * ever run there, so after one warning the home's files are read as they are,
 * as on a volume with no access lists. `profile` is an option only so tests
 * can name one.
 */
export function readOwnFileSync(file: string, { platform = process.platform, profile = os.homedir(), inAntonHome = false }: PlatformOption & { profile?: string; inAntonHome?: boolean } = {}): Buffer | null {
  // Before any lookup of the file, which that account's daemon would answer as it likes.
  if (readerRefusalAt(file, platform, inAntonHome) !== null) {
    warnSkippedInHome();
    return null;
  }
  if (platform === 'win32') {
    const unchecked = homeNotWalked(file, profile);
    if (unchecked !== null) return readOwnerCheckedFileSync(file, unchecked);
  }
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  } catch (err) {
    const code = errorCode(err);
    if (code !== 'ENOENT' && code !== 'EACCES') throw err;
    /* The kernel keeps the user out of root's leftover, or of what root's
     * link leads to, or that link leads to nothing. */
    if (platform !== 'win32' && inAntonHome) {
      const named = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      const leftover = named === undefined ? null : rootsLeftoverInAntonHomeSync(file, named, null, platform);
      if (leftover === 'roots-unread' || leftover === 'roots-link-refused') {
        warnRootsLeftover(file, leftover);
        return null;
      }
    }
    if (code === 'ENOENT') return null;
    throw err;
  }
  try {
    const owner = platform === 'win32' ? (judgedNotTheUsersOnWindows(file) ? 'another-accounts' : 'the-users') : posixOwnerOf(file, fd, inAntonHome, platform);
    if (owner === 'another-accounts') {
      warnSkippedInHome();
      return null;
    }
    if (owner !== 'the-users') {
      warnRootsLeftover(file, owner);
      return null;
    }
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function warnSkippedInHome(): void {
  diagnostic(LOGGER, 'WARNING', 'private_files_skipped_a_file_another_account_owns_in_a_home', '[private-files] skipped a file in a Cowork home that is another account’s, or a link to one, which the next write replaces, or a file in a folder another account owns or serves through FUSE, where Cowork writes nothing either');
}

/* On Windows, `file`'s path under its folder's real path when that folder is
 * outside `profile` and in no home the walk has checked in this process
 * (`homesWalked`), so the file must pass its own owner read; otherwise null. A
 * folder that is not there holds nothing to read, so it needs no owner read. */
function homeNotWalked(file: string, profile: string): string | null {
  if (ownerReadsUnavailable) return null;
  let folder: string;
  try {
    folder = fs.realpathSync.native(path.dirname(file));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null;
    throw err;
  }
  if (isInsideFolder(fs.realpathSync.native(profile), folder)) return null;
  if ([...homesWalked].some((home) => isInsideFolder(home, folder))) return null;
  return path.join(folder, path.basename(file));
}

/* `file`, in a Windows home outside the profile that the walk has not checked,
 * read only when it is a regular file whose owner is the user, Administrators
 * or SYSTEM. `named` is its path under its folder's real path, which every
 * step below uses, as the walk names its entries. A link at its name is
 * skipped without an owner read, since Get-Acl would read its target's owner.
 * The file is held open with share mode 0 (`heldExclusively`) while one
 * CLM-safe owner read runs (`readWindowsOwnersSync`), so no one can rename or
 * delete it meanwhile, and the name must still name the held file once the
 * read is done. A file another account owns and one whose owner Windows won't
 * show the user read as none, and one whose owner read can't run throws
 * `OwnerUnread`. The answer is kept for the file's identity
 * (`ownersReadBeforeWalk`), for the rest of the launch. Anything at the name
 * but a regular file or a link is read as it is, which throws, as a read of a
 * folder does. */
function readOwnerCheckedFileSync(file: string, named: string): Buffer | null {
  const seen = fs.lstatSync(named, { throwIfNoEntry: false });
  if (seen === undefined) return null;
  if (seen.isSymbolicLink()) {
    warnSkippedInHome();
    return null;
  }
  if (!seen.isFile()) return fs.readFileSync(file);
  let fd: number;
  try {
    fd = fs.openSync(named, fs.constants.O_RDONLY | heldExclusively());
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null;
    throw err;
  }
  try {
    const held = fs.fstatSync(fd, { bigint: true });
    const identity = `${held.dev}:${held.ino}`;
    if (!namesHeldFile(named, fd)) {
      warnSkippedInHome();
      return null;
    }
    const known = ownersReadBeforeWalk.get(named);
    let read = known?.identity === identity ? known.read : undefined;
    if (read === undefined) {
      read = ownerReadSync(named);
      if (!namesHeldFile(named, fd)) {
        warnSkippedInHome();
        return null;
      }
      // As a volume with no access lists, once the owner read can't run here at all.
      if (read === 'unread' && ownerReadsCannotRun()) return fs.readFileSync(fd);
      if (read !== 'unread') ownersReadBeforeWalk.set(named, { identity, read });
    }
    if (read === 'accepted') return fs.readFileSync(fd);
    if (read === 'refused') {
      warnSkippedInHome();
      return null;
    }
    diagnostic(LOGGER, 'WARNING', 'private_files_could_not_read_the_owner_of_a_file_in_a_home', '[private-files] Windows could not report who owns a file in a Cowork home outside the profile, so Cowork neither reads it nor writes over it');
    throw new OwnerUnread(file);
  } finally {
    fs.closeSync(fd);
  }
}

/* One owner read of `file`, by `readWindowsOwnersSync`. */
function ownerReadSync(file: string): OwnerReadBeforeWalk {
  let owners: WindowsOwners;
  try {
    owners = readWindowsOwnersSync([file]);
  } catch {
    return 'unread';
  }
  const [owner] = owners.owners;
  return owner.kind === 'owner' && isAcceptedOwner(owner.sid, owners.user) ? 'accepted' : 'refused';
}

/** `readOwnFileSync`'s bytes as UTF-8 text. Throws `OwnerUnread` as it does. */
export function readOwnTextFileSync(file: string, options: PlatformOption & { profile?: string; inAntonHome?: boolean } = {}): string | null {
  return readOwnFileSync(file, options)?.toString('utf-8') ?? null;
}

async function readOwnFileOnWindows(file: string, profile: string): Promise<OwnFileRead> {
  const named = fs.lstatSync(file, { throwIfNoEntry: false });
  if (named === undefined) return { kind: 'absent' };
  if (named.isSymbolicLink()) return { kind: 'refused', refusal: 'link' };
  if (!named.isFile()) throw new Error(`${file} is not a regular file`);
  if (isInsideFolder(fs.realpathSync.native(profile), fs.realpathSync.native(file))) return { kind: 'read', data: fs.readFileSync(file) };
  const fd = fs.openSync(file, fs.constants.O_RDONLY | heldExclusively());
  try {
    if (!namesHeldFile(file, fd)) throw new ChangedWhileChecked(file);
    let owners: WindowsOwners;
    try {
      owners = await readWindowsOwners([file]);
    } catch (err) {
      throw new CheckIncomplete(file, { kind: 'owners', timedOut: ranOutOfTime(err) }, { cause: err });
    }
    const [verdict] = verdictsOf(owners);
    if (!namesHeldFile(file, fd) || verdict === 'gone') throw new ChangedWhileChecked(file);
    if (verdict !== 'accepted') return { kind: 'refused', refusal: verdict };
    return { kind: 'read', data: fs.readFileSync(fd) };
  } finally {
    fs.closeSync(fd);
  }
}

/** The file a home carries once every entry in it has lost its group and other
 *  bits. Written only after a complete pass, so a pass that failed anywhere
 *  runs again at the next launch. */
export const PRIVATE_MODES_MARKER = '.private-modes';

/** The file a folder carries once its one-time hard-link cut completed
 *  (`cutForeignHardLinksOnce`). */
export const HARD_LINKS_CUT_MARKER = '.hard-links-cut';

/* Code mode compares the modes of its copies with the user's repository, so
 * the pass pins this folder and changes no mode below it but a hard-linked
 * file's (`isForeignHardLinkCandidate`). It sits directly under each store
 * root: the home, an account root, or an organization root. */
const CODING_DIR = 'coding';

/* The role of a folder visited by a pass. Checkout containers are pinned but never entered.
 * `private-tree` is a repository's `.claude-mindshub/config` or a folder below
 * it: its files get the same cut, and the folder itself keeps only its
 * owner's bits (`closeFolder`). `legacy-anton` is the legacy `~/.anton` or a
 * folder below it: a file another account may have hard-linked gets its own
 * inode, which keeps the owner's bits (`rewriteAsSingleName`), as anton's own
 * walk of that folder gives it, behind the marker both share, and every other
 * mode stays as it is. */
type FolderRole = 'store-root' | 'store-container' | 'projects' | 'project' | 'mindshub' | 'private-tree' | 'legacy-anton' | 'plain';

function childRole(parent: FolderRole, name: string): FolderRole {
  if (parent === 'private-tree' || parent === 'legacy-anton') return parent;
  if (parent === 'store-root' && (name === ACCOUNTS_DIR || name === ORGS_DIR)) return 'store-container';
  if (parent === 'store-container') return 'store-root';
  if (parent === 'store-root' && name === 'projects') return 'projects';
  if (parent === 'projects') return 'project';
  if (parent === 'project' && name === '.claude-mindshub') return 'mindshub';
  return 'plain';
}

/* A folder that holds checkouts is pinned to 0700. Task worktrees under a
 * project's `.claude-mindshub/tasks` are not entered at all. */
function holdsCheckouts(role: FolderRole, name: string): boolean {
  return (role === 'store-root' && name === CODING_DIR) || (role === 'mindshub' && name === 'tasks');
}

/* What chmodSeenEntry did. `replaced`: the name no longer holds the entry the
 * pass saw. `not-kept`: the filesystem refused the mode (MODES_NOT_KEPT_CODES). */
type SeenChmod = 'changed' | 'replaced' | 'not-kept';

async function chmodOrNotKept(change: () => Promise<void>): Promise<SeenChmod> {
  try {
    await change();
    return 'changed';
  } catch (err) {
    if (modesNotKept(err)) return 'not-kept';
    throw err;
  }
}

/* Set the mode of an entry the pass has just lstat'ed. A file or folder is
 * changed through a descriptor opened with O_NOFOLLOW, after checking that it
 * is still the inode lstat saw, so an entry swapped for a link in between is
 * refused rather than followed. A socket, a FIFO or a device cannot be opened
 * safely, and an entry without its owner's read bit cannot be opened at all;
 * those use a volume file ID on macOS or a metadata-only descriptor on Linux.
 *
 * Returns `replaced`, and changes nothing, when the name no longer holds the
 * entry lstat saw: a different inode, a link (ELOOP) or a file where a folder
 * was (ENOTDIR). The sidecar's own temp-and-rename writes do this while the
 * pass runs. The replacement was made inside a folder that is already private
 * (the pass tightens a folder before it reads it, and the boot pin covers the
 * home), so it needs no mode of its own, like any file created after the
 * pass. */
async function chmodSeenEntry(entry: string, seen: fs.BigIntStats, mode: number): Promise<SeenChmod> {
  const sameEntry = (opened: fs.BigIntStats) => opened.dev === seen.dev && opened.ino === seen.ino && opened.uid === seen.uid;
  if (seen.isFile() || seen.isDirectory()) {
    let handle: fs.promises.FileHandle | null = null;
    try {
      handle = await fs.promises.open(entry, openNoFollowFlags(seen.isDirectory() ? fs.constants.O_DIRECTORY : 0));
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ELOOP' || code === 'ENOTDIR') return 'replaced';
      if (code !== 'EACCES') throw err;
    }
    if (handle !== null) {
      const opened = handle;
      try {
        if (!sameEntry(await opened.stat({ bigint: true }))) return 'replaced';
        return await chmodOrNotKept(() => opened.chmod(mode));
      } finally {
        await opened.close();
      }
    }
  }
  if (process.platform === 'darwin') {
    // Volume file IDs address the inode itself without opening a FIFO or device.
    const byId = volumePath(seen.dev, seen.ino);
    if (byId !== null) return chmodOrNotKept(() => fs.promises.chmod(byId, mode));
    /* FAT and exFAT resolve no file IDs. lchmod never follows a link, and the
     * entry is checked right before it. */
    if (!sameEntry(await fs.promises.lstat(entry, { bigint: true }))) return 'replaced';
    return chmodOrNotKept(() => fs.promises.lchmod(entry, mode));
  }
  // Linux O_PATH opens special and unreadable entries without opening their
  // contents. Node does not expose the flag by name. Keep the inode alive and
  // change its permissions through the descriptor after checking its identity.
  const O_PATH = 0o10000000;
  const reference = await fs.promises.open(entry, O_PATH | fs.constants.O_NOFOLLOW);
  try {
    if (!sameEntry(await reference.stat({ bigint: true }))) return 'replaced';
    return await chmodOrNotKept(() => fs.promises.chmod(`/proc/self/fd/${reference.fd}`, mode));
  } finally {
    await reference.close();
  }
}

/* Linux's fs.protected_hardlinks, on by default on Ubuntu, Debian and Fedora,
 * stops an account from hard-linking a file it cannot also write. */
const PROTECTED_HARDLINKS_SETTING = '/proc/sys/fs/protected_hardlinks';

/* False wherever the setting cannot be read, as on macOS, which has no such
 * protection. False is the cautious answer: it makes the pass tighten every
 * hard-linked file. */
async function hardLinksAreProtected(): Promise<boolean> {
  try {
    return (await fs.promises.readFile(PROTECTED_HARDLINKS_SETTING, 'utf8')).trim() === '1';
  } catch {
    return false;
  }
}

/* `hardLinksAreProtected`, for a reader that must answer at once (`readOwnFileSync`). */
function hardLinksAreProtectedSync(): boolean {
  try {
    return fs.readFileSync(PROTECTED_HARDLINKS_SETTING, 'utf8').trim() === '1';
  } catch {
    return false;
  }
}

/* A file with more than one name shares one inode, and so one mode, with a
 * name that can sit outside the home: on Linux uv, pnpm and bun hard-link
 * package files from their caches into every environment they install. So the
 * pass never changes such a file's mode in place, which would change it at
 * that name too. Where hard links are protected and the file grants no group
 * or other write, no other account can have made such a link, so the file is
 * left as it is. Anywhere else another account may have planted the link
 * before the upgrade to keep reading the file, so the pass gives the name it
 * reached its own inode with the mode it wants (`rewriteAsSingleName`), and
 * every other name keeps the old inode and its mode. */
function isOwnHardLink(seen: fs.BigIntStats, hardLinksProtected: boolean): boolean {
  return hardLinksProtected && seen.isFile() && seen.nlink > 1n && (Number(seen.mode) & GROUP_AND_OTHER_WRITE) === 0;
}

/* A regular file with a second name that only the user can have made
 * (`isOwnHardLink`) is not one. */
function isForeignHardLinkCandidate(seen: fs.BigIntStats, hardLinksProtected: boolean): boolean {
  return seen.isFile() && seen.nlink > 1n && !isOwnHardLink(seen, hardLinksProtected);
}

/* The mode the pass gives an entry it reached in a folder of `role`, or null to
 * leave it as it is. */
function wantedMode(role: FolderRole, name: string, seen: fs.BigIntStats, hardLinksProtected: boolean): number | null {
  const current = Number(seen.mode) & MODE_BITS;
  if (role === 'legacy-anton') return null;
  // A `private-tree` folder is closed once it is open for its listing (`closeFolder`).
  if (role === 'private-tree') return isForeignHardLinkCandidate(seen, hardLinksProtected) ? stripGroupAndOther(current) : null;
  if (isOwnHardLink(seen, hardLinksProtected)) return null;
  if (seen.isDirectory() && holdsCheckouts(role, name)) return PRIVATE_DIR_MODE;
  return stripGroupAndOther(current);
}

/** An entry below a folder that must hold only the user's entries, and why it
 *  is refused (`checkPrivateTreeOnce`), or the first entry another account
 *  owns in a Cowork home (`tightenHomeOnce`). */
export interface RefusedEntry {
  refusal: Extract<PrivateFolderRefusal, 'link' | 'another-owner' | 'owner-unreadable' | 'unlistable' | 'access-list' | 'another-owner-in-home' | 'external-link-unchecked' | 'cannot-remove-shared-folder' | 'others-fuse-mount'>;
  entry: string;
}

/** What kept a one-time pass from finishing. `entry`: an entry it could not
 *  read or change, with the error's code when it has one. `owners`: Windows
 *  could not report who owns the entries, or ran past the time limit. `marker`:
 *  every entry was handled, but the marker could not be written. */
export type CheckFailure =
  | { kind: 'entry'; entry: string; code: string | null }
  | { kind: 'owners'; timedOut: boolean }
  | { kind: 'marker'; code: string | null };

/** A check that could not look at every entry below `folder`, and why. Only a
 *  check that looked at every entry may let a task through. */
export class CheckIncomplete extends Error {
  constructor(readonly folder: string, readonly failure: Exclude<CheckFailure, { kind: 'marker' }>, options?: { cause?: unknown }) {
    super(`Could not finish checking every entry below ${folder}`, options);
    this.name = 'CheckIncomplete';
  }
}

/** A reader could not learn who owns `file`, or whose program answers for
 *  it. In a Windows home outside the profile that the walk has not checked,
 *  `readOwnFileSync`'s owner read failed while PowerShell itself runs, as one
 *  past its time limit does (`ownerReadsCannotRun`). On Linux, a check before
 *  the read could not read the mount table, so it can't tell whether another
 *  account's FUSE mount sits at, above or inside the file
 *  (`readerRefusalAt`); `cause` is then that check's `mount-table-unread`
 *  refusal, and this has its words. The file may be the user's own, so it is
 *  neither "no file" nor read: a caller that only reads it takes it as none,
 *  and a caller that would write back a change merged into it writes nothing
 *  and fails with this message. */
export class OwnerUnread extends Error {
  constructor(readonly file: string, options?: { cause: PrivateFolderError }) {
    super(options?.cause.message ?? `Cowork could not check who owns ${file}, because Windows did not finish its owner check, so it left the file as it is. Start Cowork again. If this keeps happening, keep the Cowork home inside your user profile.`, options);
    this.name = 'OwnerUnread';
  }
}

/** `left-unchecked`: the pass did all it could, but left `unchecked` entries
 *  it could not check, so it recorded no marker and runs again
 *  (`UncheckedEntries`). `refused` with `another-owner-in-home`: the home pass
 *  found entries another account owns, and `named` holds them, by their path
 *  under the home, up to `NAMED_ENTRIES_CAP`, with their count. `refused`
 *  with `others-fuse-mount`: `missing` is the name not made yet whose making
 *  lets the check go on (`PrivateFolderError.missing`). */
export type OncePassResult =
  | { kind: 'tightened'; changed: number; skipped: number }
  | { kind: 'already-tightened' }
  | { kind: 'skipped'; reason: 'windows' | 'another-owner' | 'missing' }
  | ({ kind: 'refused'; named?: NamedEntries; missing?: string } & RefusedEntry)
  | { kind: 'left-unchecked'; changed: number; skipped: number; unchecked: number }
  | { kind: 'incomplete'; changed: number; failures: number; failure: CheckFailure };

/* What a pass does with an entry it can't check: one another account owns,
 * which it never enters, or a folder of the user's that it can't list. */
type UncheckedEntries =
  /* The home pass: name every entry another account owns on the home's
   * device, and refuse the home by those names, without the marker. One on
   * another device, or at a mount top, is left as it is, since only the user
   * or an administrator can mount there. A folder whose owner can't list it
   * counts as `skipped`: its own mode shuts every other account out of what
   * is below it. */
  | { kind: 'name-and-refuse' }
  /* Leave it, record no marker, and log `event`, so the pass runs again at the
   * next launch, and so does anton's walk, which shares the marker and refuses
   * such an entry by name. */
  | { kind: 'unmarked'; event: string }
  /* Return the first one as `refused`, without the marker. */
  | { kind: 'refuse' };

/* One run of a one-time pass. `skipped` counts what the pass leaves for good:
 * an entry whose mode the filesystem refuses, and, where the pass skips
 * unchecked entries, a folder its owner can't list or search. Their folders
 * above are private, and nothing would change on the next launch.
 * `compareOwners` is false on a filesystem that records no owner, where every
 * entry reports the same foreign one. `unchecked` counts the entries the pass
 * could not check, and `firstUnchecked` is the first, where the pass doesn't
 * skip them. `foreign` holds the entries another account owns that the home
 * pass names, in the order it found them. `firstFailure` is the first error
 * and the entry it hit. Each
 * names an entry by its path under the pass's real root, `root`. */
interface PassRun {
  external: ExternalBudget;
  platform: NodeJS.Platform;
  uid: bigint;
  dev: bigint;
  root: string;
  mountPoints: ReadonlySet<string>;
  /* The mount points, anywhere in the mount table, of the FUSE mounts
   * another account made (`MountsBelow.othersFuse`), which count as that
   * account's entries, so a link of root's that leads outside the home to
   * one counts it too (`rootMadeAt`). The home pass names those in the home
   * from the mount table, and never looks at one (`nameOthersFuseInHome`). */
  othersFuse: OthersFuse;
  compareOwners: boolean;
  hardLinksProtected: boolean;
  /* The home pass (`OncePass.home`). */
  home: boolean;
  takesRootsEntries: boolean;
  /* The entries root or an administrator owns that the pass passed over,
   * which no other account can write, and which it names in a warning with
   * recovery advice (`rootMadeAt`). */
  rootsUnread: string[];
  /* The account directory, read at most once, when a root link's resolution
   * or an administrator's link needs it (`directoryOnce`). */
  directory: DirectoryOnce;
  uncheckedEntries: UncheckedEntries;
  unchecked: number;
  firstUnchecked: RefusedEntry | null;
  foreign: string[];
  /* Those of `foreign` that are the tops of FUSE mounts another account
   * made (`takeOthersFuseTop`, `nameOthersFuseInHome`), which the refusal
   * says to unmount (`NamedEntries.mounts`). */
  othersMounts: Set<string>;
  changed: number;
  skipped: number;
  failures: number;
  firstFailure: { err: unknown; entry: string } | null;
}

/* An entry root made is one the home pass takes as the user's (`rootMade`),
 * as Windows accepts Administrators: only root can make it, and root can
 * already read the folder. A Docker bind mount or an earlier sudo run leaves
 * such entries. */
const ROOT_UID = 0n;

/* How a pass that takes root's entries as the user's
 * (`OncePass.takesRootsEntries`) takes one root owns (`rootMade`). */
type RootEntry = 'kept' | 'passed-over' | 'not-root-made';

/* The read, write and search bits the user gets on an entry another account
 * owns, as POSIX grants them: the group's when the user is in the entry's
 * group, and the other bits when not. Access lists, such as macOS's, are not
 * read. */
function usersAccess(seen: fs.BigIntStats): number {
  const gid = Number(seen.gid);
  const inGroup = gid === process.getgid?.() || (process.getgroups?.() ?? []).includes(gid);
  const mode = Number(seen.mode);
  return inGroup ? (mode >> 3) & 0o7 : mode & 0o7;
}

/* How the pass takes an entry root owns, by its own lstat `seen`, as anton's
 * `_root_made` takes one in `~/.anton` (anton/utils/private_dir.py). Only
 * root can have made a folder at its name in the user's folder, or a link or
 * a file with one name there; on macOS any account can give root's file or
 * link another name in a folder it can write, as an older build left the
 * homes. So, by the mode bits:
 * - `kept`: a folder the user can list and search; a link with one name, which
 *   counts only by its resolution (`resolveRootsLink`); or a file with one
 *   name, or with a second name only the user can have made
 *   (`isOwnHardLink`), that the user can read and that neither its group nor
 *   others can write. A caller then asks the kernel too (`kernelLetsRead`).
 * - `passed-over`: a folder the user can't both list and search, or such a
 *   file the user can't read, or that its group or others can write (`sudo`
 *   makes 0644 or 0600 files, so this costs nothing legitimate). It is left
 *   as it is and named in a warning that gives recovery advice, as anton's
 *   `_root_made` leaves one in `~/.anton`, where nothing reads it. The
 *   sidecar reads a Cowork home's entries by their path, so the home pass
 *   takes such a file another account can write as another account's
 *   (`rootMadeAt`).
 * - `not-root-made`: anything else, such as root's file or link with another
 *   name, or a socket or device. It counts as another account's. */
function rootMade(seen: fs.BigIntStats, hardLinksProtected: boolean): RootEntry {
  if (seen.isSymbolicLink()) return seen.nlink === 1n ? 'kept' : 'not-root-made';
  let need: number;
  if (seen.isDirectory()) need = 0o5;
  else if (seen.isFile() && (seen.nlink === 1n || isOwnHardLink(seen, hardLinksProtected))) {
    if ((Number(seen.mode) & GROUP_AND_OTHER_WRITE) !== 0) return 'passed-over';
    need = 0o4;
  } else return 'not-root-made';
  return (usersAccess(seen) & need) === need ? 'kept' : 'passed-over';
}

/* The errors that say the kernel keeps the user out of an entry: a mode or
 * an access list (EACCES), or macOS's privacy protection or a file flag
 * (EPERM). */
const DENIED_CODES = new Set(['EACCES', 'EPERM']);

/* Whether the kernel lets the user read the entry at `entry`, and search it
 * when it is a folder: the mode bits `usersAccess` reads miss an
 * access list, such as macOS's, or a mount option. A denial is an answer;
 * any other error, such as EIO, rejects. */
async function kernelLetsRead(entry: string, folder: boolean): Promise<boolean> {
  try {
    await fs.promises.access(entry, fs.constants.R_OK | (folder ? fs.constants.X_OK : 0));
    return true;
  } catch (err) {
    if (DENIED_CODES.has(errorCode(err) ?? '')) return false;
    throw err;
  }
}

/* `kernelLetsRead`, for a reader that must answer at once. */
function kernelLetsReadSync(entry: string, folder: boolean): boolean {
  try {
    fs.accessSync(entry, fs.constants.R_OK | (folder ? fs.constants.X_OK : 0));
    return true;
  } catch (err) {
    if (DENIED_CODES.has(errorCode(err) ?? '')) return false;
    throw err;
  }
}

/* How a link with one name that root or an administrator owns is taken, by
 * its resolution (`resolveRootsLink`):
 * - `kept`: it counts as the user's. `entry` is the real path of the entry
 *   it resolves to, and `seen` its lstat, which a reader that opens the link
 *   compares with what it opened. A folder there that sits outside the folder
 *   a pass walks counts only by everything below it (`judgeFolderOutside`).
 * - `passed-over`: the `~/.anton` readers read nothing through it, and it is
 *   named with recovery advice. `reason` says why: the entry it resolves to
 *   is root's or an administrator's and is neither a regular file nor a folder
 *   (`not-a-file-or-folder`), or its group or others can write it
 *   (`writable`), each with that entry's real path in `entry` and its lstat
 *   in `seen`; the user can't read it (`unreadable`); or the resolution
 *   stopped at a folder that passed, with ENOENT, ENOTDIR or EACCES, or past
 *   `LINKS_FOLLOWED_MAX` links (`unresolved`). The sidecar and anton read a
 *   Cowork home's entries by their path, through such a link too, so the home
 *   pass (`rootMadeAt`) and the judgment of the home's `uv`
 *   (`exposureOfRootsLink`) judge it by what another account can write
 *   through it (`judgeRootsLink`).
 * - `refused`: it counts as another account's: a folder on the way is one
 *   another account can write, or another account owns the entry it resolves
 *   to. */
type RootsLink =
  | { kind: 'kept'; entry: string; seen: fs.BigIntStats }
  | { kind: 'passed-over'; reason: 'not-a-file-or-folder' | 'writable'; entry: string; seen: fs.BigIntStats }
  | { kind: 'passed-over'; reason: 'unreadable' | 'unresolved' }
  | { kind: 'refused' };

const REFUSED_LINK: RootsLink = { kind: 'refused' };
const UNRESOLVED_LINK: RootsLink = { kind: 'passed-over', reason: 'unresolved' };

/* As Linux's MAXSYMLINKS: the most links one resolution follows, the first
 * one included. */
const LINKS_FOLLOWED_MAX = 40;

/* No FUSE mount of another account's, as off Linux. */
const NO_FUSE_MOUNTS: OthersFuse = { has: async () => false, where: async () => [], reachedAt: async () => null };

/* The errors that stop a resolution at a folder that passed, which pass the
 * link over: nothing is there, a name is no folder, the user can't look, or
 * too many links. */
const UNRESOLVED_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP']);

/* Where a link's text `target` starts, `from` for a relative one and `/` for
 * an absolute one, and its names in order. */
function linkSteps(target: string, from: string): { at: string; names: string[] } {
  return { at: path.isAbsolute(target) ? path.sep : from, names: target.split(path.sep).filter((name) => name !== '' && name !== '.') };
}

/* Whether the resolution may look the next name up in the folder `here`,
 * which `exposure` says another account can write (`exposureBy`), now that it found
 * `next` there: only in a sticky folder, such as /tmp, exposed through its
 * write bits alone, and only when `next` is root's or the user's, which no
 * other account can rename or remove there. */
function passesExposedFolder(here: fs.BigIntStats, exposure: ExposureReason, next: fs.BigIntStats, uid: bigint): boolean {
  return exposure !== 'another-owner' && (Number(here.mode) & 0o1000) !== 0 && (next.uid === ROOT_UID || next.uid === uid);
}

/* How the entry a link resolves to, at the real path `entry`, which lstat
 * read as `seen`, is taken, once every folder on the way passed, by its owner
 * and its mode bits, or `kernel` when only the kernel's answer is left to ask
 * (`kernelLetsRead`). */
function finalOfLink({ entry, seen }: { entry: string; seen: fs.BigIntStats }, uid: bigint, directory: AccountDirectory | null): RootsLink | 'kernel' {
  if (seen.uid === uid) return { kind: 'kept', entry, seen };
  if (!countsLikeRoot(seen.uid, directory)) return REFUSED_LINK;
  if (!seen.isFile() && !seen.isDirectory()) return { kind: 'passed-over', reason: 'not-a-file-or-folder', entry, seen };
  if ((Number(seen.mode) & GROUP_AND_OTHER_WRITE) !== 0) return { kind: 'passed-over', reason: 'writable', entry, seen };
  const need = seen.isDirectory() ? 0o5 : 0o4;
  return (usersAccess(seen) & need) === need ? 'kernel' : { kind: 'passed-over', reason: 'unreadable' };
}

/* Whether a look below a link of root's or an administrator's must not look
 * up the name `name` in the folder at `folder` (`resolveRootsLink`,
 * `judgeFolderOutside`), by the mount table's first read (`othersFuse`):
 * that name is the top of a FUSE mount another account made, or the folder
 * holds such a top as one of its entries, whatever spelling of its path the
 * look took, and `name` is that top's own name, or the folder's listing
 * leaves open which entry a lookup of `name` finds
 * (`topsTheListingLeavesOpen`): it doesn't show `name` or such a top's own
 * name byte for byte, as for a case variant, a name with a dot at its end or
 * an 8.3 short name, `name` folds to such a top's own name, or the listing
 * fails, as for a folder the user may search but not list
 * (`OthersFuse.reachedAt`). That account's daemon would answer the lookup as
 * it likes. The start gate takes a name the same way (`topNameMayReach`). */
async function othersFuseMayAnswer(othersFuse: OthersFuse, folder: string, name: string): Promise<boolean> {
  if (await othersFuse.has(path.join(folder, name))) return true;
  return (await othersFuse.reachedAt(folder, name)) !== null;
}

/* How the link with one name at `link`, which root or an administrator owns,
 * is taken (`RootsLink`), by its resolution (anton's and
 * cowork-server's resolvers follow the same rule). `folder` is the real path
 * of the folder that holds the link, where a relative target starts; `link`
 * may be a path through that folder's descriptor (`openDirectoryPath`). It
 * resolves one name at a time, from `folder` or from `/`, follows each link
 * by its text (readlink), at most `LINKS_FOLLOWED_MAX` of them, and judges
 * every folder it looks a name up in by the proven-exposure test
 * (`exposureBy`), reading the account directory once, only when an owner or a
 * group-write bit needs it (`directory`). Then the entry it resolves to
 * decides (`finalOfLink`): the user's own, or root's or an administrator's
 * regular file or folder that the user can read, by the bits and the kernel,
 * and that neither its group nor others can write, is kept. A name on the way
 * that `othersFuse` holds, the top of a FUSE mount another account made, or
 * one in a folder that holds such a top as an entry whose listing leaves
 * open which entry a lookup of it finds (`othersFuseMayAnswer`), refuses the
 * link before any lookup of it, whatever its daemon would answer there. Rejects on any other error,
 * such as EIO, and the caller's check stops, to run again. */
async function resolveRootsLink(link: string, folder: string, uid: bigint, directory: DirectoryOnce, othersFuse: OthersFuse = NO_FUSE_MOUNTS): Promise<RootsLink> {
  try {
    let followed = 1;
    let { at, names } = linkSteps(await fs.promises.readlink(link), folder);
    let final: { entry: string; seen: fs.BigIntStats } | null = null;
    while (names.length > 0) {
      const name = names.shift()!;
      if (name === '..') {
        at = path.dirname(at);
        continue;
      }
      const here = await fs.promises.lstat(at, { bigint: true });
      const exposure = exposureBy(here, uid, needsDirectory(here, uid) ? await directory() : null);
      if (await othersFuseMayAnswer(othersFuse, at, name)) return REFUSED_LINK;
      const entry = path.join(at, name);
      let seen: fs.BigIntStats;
      try {
        seen = await fs.promises.lstat(entry, { bigint: true });
      } catch (err) {
        // Another account that can write the folder could make what is missing.
        if (exposure !== null) return REFUSED_LINK;
        throw err;
      }
      if (exposure !== null && !passesExposedFolder(here, exposure, seen, uid)) return REFUSED_LINK;
      if (seen.isSymbolicLink()) {
        if (++followed > LINKS_FOLLOWED_MAX) return UNRESOLVED_LINK;
        const next = linkSteps(await fs.promises.readlink(entry), at);
        at = next.at;
        names = [...next.names, ...names];
      } else if (names.length === 0) {
        final = { entry, seen };
      } else if (seen.isDirectory()) {
        at = entry;
      } else {
        return UNRESOLVED_LINK;
      }
    }
    final ??= { entry: at, seen: await fs.promises.lstat(at, { bigint: true }) };
    const taken = finalOfLink(final, uid, needsDirectory(final.seen, uid) ? await directory() : null);
    if (taken !== 'kernel') return taken;
    return (await kernelLetsRead(final.entry, final.seen.isDirectory())) ? { kind: 'kept', ...final } : { kind: 'passed-over', reason: 'unreadable' };
  } catch (err) {
    if (UNRESOLVED_CODES.has(errorCode(err) ?? '')) return UNRESOLVED_LINK;
    throw err;
  }
}

/* `resolveRootsLink`, for a reader that must answer at once
 * (`readOwnFileSync`), step for step the same. */
function resolveRootsLinkSync(link: string, folder: string, uid: bigint, directory: () => AccountDirectory | null): RootsLink {
  try {
    let followed = 1;
    let { at, names } = linkSteps(fs.readlinkSync(link), folder);
    let final: { entry: string; seen: fs.BigIntStats } | null = null;
    while (names.length > 0) {
      const name = names.shift()!;
      if (name === '..') {
        at = path.dirname(at);
        continue;
      }
      const here = fs.lstatSync(at, { bigint: true });
      const exposure = exposureBy(here, uid, needsDirectory(here, uid) ? directory() : null);
      const entry = path.join(at, name);
      let seen: fs.BigIntStats;
      try {
        seen = fs.lstatSync(entry, { bigint: true });
      } catch (err) {
        if (exposure !== null) return REFUSED_LINK;
        throw err;
      }
      if (exposure !== null && !passesExposedFolder(here, exposure, seen, uid)) return REFUSED_LINK;
      if (seen.isSymbolicLink()) {
        if (++followed > LINKS_FOLLOWED_MAX) return UNRESOLVED_LINK;
        const next = linkSteps(fs.readlinkSync(entry), at);
        at = next.at;
        names = [...next.names, ...names];
      } else if (names.length === 0) {
        final = { entry, seen };
      } else if (seen.isDirectory()) {
        at = entry;
      } else {
        return UNRESOLVED_LINK;
      }
    }
    final ??= { entry: at, seen: fs.lstatSync(at, { bigint: true }) };
    const taken = finalOfLink(final, uid, needsDirectory(final.seen, uid) ? directory() : null);
    if (taken !== 'kernel') return taken;
    return kernelLetsReadSync(final.entry, final.seen.isDirectory()) ? { kind: 'kept', ...final } : { kind: 'passed-over', reason: 'unreadable' };
  } catch (err) {
    if (UNRESOLVED_CODES.has(errorCode(err) ?? '')) return UNRESOLVED_LINK;
    throw err;
  }
}

/* Whether the real path `entry` sits outside the folder whose real path is
 * `inside`. */
function isOutsideFolder(inside: string, entry: string): boolean {
  const relative = path.relative(inside, entry);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

/* The folder a pass or a judgment walks, by its real path `root`, the names
 * right in it that the walk never enters (`unwalked`), as the home pass's
 * `.moved-aside` (`unwalkedInHome`), and the tops of the FUSE mounts another
 * account made, in that folder and outside it (`MountsBelow.othersFuse`),
 * which a look below a link of root's takes as that account's entries
 * without looking at them, with the platform whose mount table named them. */
interface ExternalBudget {
  entries: number;
  milliseconds: number;
}

/* One budget per walk, shared by all directory aliases. Count only the time
 * spent checking aliases, not the ordinary walk of a large home. */
function externalBudget(): ExternalBudget {
  return { entries: 20_000, milliseconds: 5_000 };
}

interface WalkedFolder {
  external: ExternalBudget;
  root: string;
  unwalked: (name: string) => boolean;
  othersFuse: OthersFuse;
  platform: NodeJS.Platform;
}

/* A walk that enters every name in its folder, as a judgment of `uv` does. */
const ENTERS_EVERY_NAME = (): boolean => false;

/* Whether the walk of `walked` leaves the folder at the real path `entry`,
 * which a link of root's or an administrator's leads to, to a look of its
 * own (`judgeFolderOutside`): it sits outside `walked.root`, or at or below a
 * name there the walk never enters, or it is `walked.root` itself, through
 * which a reader reaches such names too. */
function walkLeaves(walked: WalkedFolder, entry: string): boolean {
  if (isOutsideFolder(walked.root, entry)) return true;
  const [first] = path.relative(walked.root, entry).split(path.sep);
  return first === '' || walked.unwalked(first);
}

/* The real path, as the volume spells it on disk, of the folder a link of
 * root's or an administrator's reaches (`resolveRootsLink`), at `reached`,
 * when the walk of `walked` leaves it (`walkLeaves`), or null. The resolution
 * spells each name as the link's text does, and a volume that folds case, as
 * macOS's APFS does by default, reaches `.moved-aside` or the home by
 * `.MOVED-ASIDE` too, which `walkLeaves`' comparison of paths would take for
 * another folder; fs.promises.realpath gives the name on disk. */
async function folderWalkLeaves(reached: { entry: string; seen: fs.BigIntStats }, walked: WalkedFolder): Promise<string | null> {
  if (!reached.seen.isDirectory()) return null;
  const onDisk = await fs.promises.realpath(reached.entry);
  return walkLeaves(walked, onDisk) ? onDisk : null;
}

/* What the folder a link of root's or an administrator's leads to holds,
 * where it sits outside the folder a pass or a judgment walks
 * (`judgeFolderOutside`): `exposed`, with why, at the first entry another
 * account can write; `unread` when nothing it read was exposed but it could
 * not read all of it; or `kept`. */
type FolderOutside = { kind: 'unchecked' } | { kind: 'kept' } | { kind: 'unread' } | { kind: 'exposed'; reason: ExposureReason };

/* A directly linked vault or library is part of the data that will be
 * consumed. Verify that target only. Never enumerate an ancestor of the home
 * or follow a second directory link into an unrelated tree. A limit is an
 * incomplete check, not evidence that a tool environment should be removed. */
async function judgeFolderOutside(top: string, seen: fs.BigIntStats, walked: WalkedFolder, uid: bigint, directory: DirectoryOnce): Promise<FolderOutside> {
  if (top !== walked.root && isInsideFolder(top, walked.root)) return { kind: 'unchecked' };
  const start = performance.now();
  try {
    return await checkLinkedDirectory(top, seen, walked, uid, directory, start + walked.external.milliseconds);
  } finally {
    walked.external.milliseconds -= performance.now() - start;
  }
}

async function checkLinkedDirectory(top: string, seen: fs.BigIntStats, walked: WalkedFolder, uid: bigint, directory: DirectoryOnce, deadline: number): Promise<FolderOutside> {
  const pending = [{ folder: top, seen }];
  const listed = new Set<string>();
  let unread = false;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (performance.now() >= deadline || --walked.external.entries < 0) return { kind: 'unchecked' };
    const { folder } = next;
    const id = `${next.seen.dev}:${next.seen.ino}`;
    if (listed.has(id)) continue;
    listed.add(id);
    const exposure = await exposureWith(next.seen, uid, directory);
    if (exposure !== null) return { kind: 'exposed', reason: exposure };
    let names: string[];
    try {
      names = await fs.promises.readdir(folder);
    } catch (err) {
      if (['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) continue;
      if (!DENIED_CODES.has(errorCode(err) ?? '')) throw err;
      unread = true;
      continue;
    }
    if (folder === walked.root) names = names.filter(walked.unwalked);
    walked.external.entries -= names.length;
    if (walked.external.entries < 0) return { kind: 'unchecked' };
    for (const name of names.sort()) {
      if (performance.now() >= deadline) return { kind: 'unchecked' };
      const entry = path.join(folder, name);
      // That account's daemon would answer the lstat as it likes.
      if (await othersFuseMayAnswer(walked.othersFuse, folder, name)) return { kind: 'exposed', reason: 'another-owner' };
      let entrySeen: fs.BigIntStats;
      try {
        entrySeen = await fs.promises.lstat(entry, { bigint: true });
      } catch (err) {
        if (errorCode(err) === 'ENOENT') continue;
        if (!DENIED_CODES.has(errorCode(err) ?? '')) throw err;
        unread = true;
        continue;
      }
      // A mount made since the table was read (`isOthersFuseTopNow`).
      if (entrySeen.dev !== next.seen.dev && (await isOthersFuseTopNow(entry, walked.platform, directory))) return { kind: 'exposed', reason: 'another-owner' };
      if (!entrySeen.isSymbolicLink()) {
        const entryExposure = entrySeen.uid === uid ? null : await exposureWith(entrySeen, uid, directory);
        if (entryExposure !== null) return { kind: 'exposed', reason: entryExposure };
        if (entrySeen.isDirectory() && walkLeaves(walked, entry)) pending.push({ folder: entry, seen: entrySeen });
        continue;
      }
      const taken = await resolveRootsLink(entry, folder, uid, directory, walked.othersFuse);
      if (taken.kind === 'refused') return { kind: 'exposed', reason: 'another-owner' };
      if (taken.kind === 'passed-over') {
        const reached = 'seen' in taken ? await exposureWith(taken.seen, uid, directory) : null;
        if (reached !== null) return { kind: 'exposed', reason: reached };
        unread = true;
      }
      // A folder passed over for a write bit no other account can use is read through it too.
      if ('seen' in taken) {
        const leaves = await folderWalkLeaves(taken, walked);
        if (leaves !== null) {
          if (isOutsideFolder(top, leaves) && isOutsideFolder(walked.root, leaves)) return { kind: 'unchecked' };
          pending.push({ folder: leaves, seen: taken.seen });
        }
      }
    }
  }
  return unread ? { kind: 'unread' } : { kind: 'kept' };
}

/* What a link of root's or an administrator's, which `resolveRootsLink` took
 * as `taken`, lets another account write that a reader reads through it, for
 * a pass or a judgment that walks `walked`. The sidecar, anton and a tool
 * environment read a Cowork home's entries by their path, through such a
 * link too, whether a `~/.anton` reader would pass it over or not, so a
 * folder it leads to that the walk leaves (`walkLeaves`), such as one outside
 * the home or its `.moved-aside`, counts by everything below it
 * (`judgeFolderOutside`), whether it is kept or passed over for a write bit
 * no other account can use, as a root:admin 0775 folder whose group holds
 * only administrators.
 * - `exposed`, with why: it is refused (`another-owner`), it is passed over at
 *   an entry another account can write (the proven-exposure test,
 *   `exposureWith`), or such a folder outside holds such an entry.
 * - `unread`: it is passed over at an entry it could not reach or the user
 *   can't read, or such a folder outside holds one it could not read.
 * - `passed-over`: it is passed over at root's or an administrator's entry
 *   that no other account can write, and nothing below is exposed or unread.
 * - `kept`: it is kept, and nothing below is exposed or unread. */
type RootsLinkJudged = FolderOutside | { kind: 'passed-over' };

async function judgeRootsLink(taken: RootsLink, walked: WalkedFolder, uid: bigint, directory: DirectoryOnce): Promise<RootsLinkJudged> {
  if (taken.kind === 'refused') return { kind: 'exposed', reason: 'another-owner' };
  if (!('seen' in taken)) return { kind: 'unread' };
  if (taken.kind === 'passed-over') {
    const reason = await exposureWith(taken.seen, uid, directory);
    if (reason !== null) return { kind: 'exposed', reason };
  }
  const leaves = await folderWalkLeaves(taken, walked);
  const below: FolderOutside = leaves === null ? { kind: 'kept' } : await judgeFolderOutside(leaves, taken.seen, walked, uid, directory);
  return below.kind === 'kept' && taken.kind === 'passed-over' ? { kind: 'passed-over' } : below;
}

/* `rootMade` for root's entry at `entry`, a path through its open folder, by
 * its lstat `seen`, in the folder whose real path is `folder`, for the home
 * pass: an entry the bits keep must pass the kernel's answer too
 * (`kernelLetsRead`), and root's link with one name is taken by its
 * resolution (`resolveRootsLink`). The sidecar and anton read a Cowork home's
 * entries by their path, so the pass reads nothing for them: root's file that
 * `rootMade` passes over and another account can write (the proven-exposure
 * test, `exposureWith`), as a 0666 one, counts as another account's, and the
 * home is refused for it, where one whose write bits no other account can use
 * is passed over and named in the warning. Root's link counts by what another
 * account can write through it (`judgeRootsLink`): as another account's when
 * that is anything, as root's 0666 file, a folder such as /tmp, or an entry
 * below a folder outside the home it leads to; passed over when it is passed
 * over or the pass can't read all of such a folder; and as the user's
 * otherwise. */
async function rootMadeAt(entry: string, folder: string, seen: fs.BigIntStats, run: PassRun): Promise<RootEntry> {
  const made = rootMade(seen, run.hardLinksProtected);
  if (made === 'passed-over' && seen.isFile() && (await exposureWith(seen, run.uid, run.directory)) !== null) return 'not-root-made';
  if (made !== 'kept') return made;
  if (!seen.isSymbolicLink()) return (await kernelLetsRead(entry, seen.isDirectory())) ? 'kept' : 'passed-over';
  const walked: WalkedFolder = { external: run.external, root: run.root, unwalked: unwalkedInHome, othersFuse: run.othersFuse, platform: run.platform };
  const judged = await judgeRootsLink(await resolveRootsLink(entry, folder, run.uid, run.directory, run.othersFuse), walked, run.uid, run.directory);
  if (judged.kind === 'unchecked') {
    const link = path.join(folder, path.basename(entry));
    run.firstUnchecked ??= { refusal: 'external-link-unchecked', entry: link };
    if (run.home) recordStartRefusal(run.root, (hold) => { hold.foreignEntries ??= new PrivateFolderError('external-link-unchecked', link); });
    return 'passed-over';
  }
  if (judged.kind === 'exposed') return 'not-root-made';
  return judged.kind === 'kept' ? 'kept' : 'passed-over';
}

/* Whose entry a pass takes the entry at `entry`, which it lstat'ed as `seen`, for. */
type WhoseEntry = 'the-users' | 'roots-unread' | 'another-accounts';

/* Whose entry the pass takes the entry at `entry`, a path through its open
 * folder whose real path is `folder`, which it lstat'ed as `seen`, for. Where
 * the pass takes root's entries (`OncePass.takesRootsEntries`), root's entry
 * is taken by `rootMadeAt`, and so is a link with one name an administrator
 * owns, as root's; any other entry of an administrator's counts as
 * another account's, as root's files keep the uid-0 rule. */
async function ownerOfEntry(run: PassRun, entry: string, folder: string, seen: fs.BigIntStats): Promise<WhoseEntry> {
  if (!run.compareOwners || seen.uid === run.uid) return 'the-users';
  if (!run.takesRootsEntries) return 'another-accounts';
  if (seen.uid !== ROOT_UID && !(seen.isSymbolicLink() && seen.nlink === 1n && countsLikeRoot(seen.uid, await run.directory()))) return 'another-accounts';
  const made = await rootMadeAt(entry, folder, seen, run);
  if (made === 'kept') return 'the-users';
  return made === 'passed-over' ? 'roots-unread' : 'another-accounts';
}

/** Where an earlier build's home pass moved what another account owned in a
 *  home. The pass never enters it, so what it holds stays as it is, and
 *  nothing in Cowork, cowork-server or anton reads it. */
export const MOVED_ASIDE_DIR = '.moved-aside';

/* The names right in a home that the user owns and its pass never enters
 * (`visitEntry`): `MOVED_ASIDE_DIR`, whose entries stay as they are, and each
 * `uv` the pass moved out of the way (`DISCARDED_TOOLS_PREFIX`), which counts
 * as the user's, is never read, and is removed when the user owns it
 * (`removeDiscardedToolEnvironments`). So a link of root's or an
 * administrator's that leads into one counts by what it holds
 * (`judgeRootsLink`). */
function unwalkedInHome(name: string): boolean {
  return name === MOVED_ASIDE_DIR || name.startsWith(DISCARDED_TOOLS_PREFIX);
}

/* An entry the pass can't check, as `run.uncheckedEntries` says. Where the
 * filesystem records no owner, a folder the user can't list says nothing about
 * whose it is, so it is left for good there too. */
function leaveUnchecked(run: PassRun, unchecked: RefusedEntry): void {
  if (run.uncheckedEntries.kind === 'name-and-refuse' || !run.compareOwners) {
    if (unchecked.refusal === 'unlistable') run.skipped += 1;
    return;
  }
  run.unchecked += 1;
  run.firstUnchecked ??= unchecked;
}

/* The refusal of a home whose pass or Windows walk found the entries
 * `foreign`, which another account owns, naming the first
 * `NAMED_ENTRIES_CAP` of them by `named`, with their count. Those `mounts`
 * holds, the tops of FUSE mounts another account made, come first, as one
 * the walk found after other entries, with how many there are in all
 * (`NamedEntries.mounts`): the message says to unmount each of them, those
 * past the names included. */
function foreignEntriesRefusal(foreign: readonly string[], { named = (entry: string) => entry, mounts = new Set<string>() }: { named?: (entry: string) => string; mounts?: ReadonlySet<string> } = {}): PrivateFolderError {
  const mounted = foreign.filter((entry) => mounts.has(entry));
  const entries = [...mounted, ...foreign.filter((entry) => !mounts.has(entry))].slice(0, NAMED_ENTRIES_CAP).map(named);
  const namedMounts: EntryList | undefined = mounted.length > 0 ? { entries: mounted.slice(0, NAMED_ENTRIES_CAP).map(named), count: mounted.length } : undefined;
  return new PrivateFolderError('another-owner-in-home', entries[0], { named: { entries, count: foreign.length, mounts: namedMounts } });
}

/* The home pass's event and message when it finds entries another account
 * owns, with the first `NAMED_ENTRIES_CAP` by their path under `home`. */
const FOREIGN_ENTRIES_EVENT = 'private_files_refused_a_home_that_holds_entries_another_account_owns';

function logForeignEntries(foreign: readonly string[], home: string): void {
  diagnostic(LOGGER, 'WARNING', FOREIGN_ENTRIES_EVENT, '[private-files] found entries another account owns in a Cowork home; Cowork won’t start until they are gone', {
    count: foreign.length,
    entries: foreign.slice(0, NAMED_ENTRIES_CAP).map((entry) => path.relative(home, entry)),
  });
}

/* The sidecar's tool environment in a home outside prod: uv installs
 * cowork-server under `uv/tools` and its commands in `uv/bin`
 * (`coworkUvToolDir` in uv-paths.ts). */
const TOOLS_DIR = 'uv';

/** Where uv keeps its lock files in a home's `uv` (`TOOLS_DIR`), by their
 *  names there (`UvLockFolders`): right in its tool folder (`coworkUvToolDir`
 *  in uv-paths.ts), where every `uv tool install` makes `.lock`.
 *  uv-paths.test.ts pins this name against that function. */
export const UV_LOCKS_IN_A_HOME: Required<UvLockFolders> = { folders: ['tools'] };

function recordFailure(run: PassRun, err: unknown, entry: string): void {
  // An entry removed while the pass ran has nothing left to tighten.
  if (errorCode(err) === 'ENOENT') return;
  run.failures += 1;
  run.firstFailure ??= { err, entry };
}

/* Walk the folder open at `handle`. Each child is reached through the open
 * parent (`openDirectoryPath`), never by its full path. On Linux that path is
 * the parent's descriptor and one name. On a macOS volume that resolves file
 * IDs it is the parent's file ID and one name, far under the 1,024 bytes the
 * kernel takes as a path, so on Linux and macOS 27 a home deeper than PATH_MAX
 * is walked too. Before macOS 27, the kernel would cut that file ID path short
 * for a child whose real path is exactly 1,024 bytes, and fail a longer one
 * with ENAMETOOLONG, so the walk fails both with ENAMETOOLONG before it reaches
 * them (`throwIfPastPathMax`). So does the legacy pass's rewrite of a file
 * whose temp name the kernel would cut (`writePrivateFileSync`). On a volume
 * that resolves no file IDs the path is the parent's own path and one name,
 * which every macOS kernel fails with ENAMETOOLONG once it reaches 1,024
 * bytes. Each such failure reports the pass incomplete, with no marker, so it
 * runs again next launch. An entry's owner is compared before
 * its device, so the top of a mount another account owns counts as that
 * account's entry, as anton's walk counts it; the walk still never enters
 * another device. The home pass takes an entry root made as the user's, and
 * a link of root's or an administrator's by its resolution, and passes over
 * what it reads nothing from (`ownerOfEntry`); the legacy pass leaves every
 * entry root owns to anton's walk (`LEGACY_ANTON_CUT`). The home pass
 * names an entry another account owns on the home's device, and the top of
 * a FUSE mount another account made, which it never looks at
 * (`PassRun.foreign`, `nameOthersFuseInHome`), leaves any other entry of
 * another account's on another device or at a mount top as it is, never
 * enters the home's `.moved-aside` or a `uv` it moved out of the way when
 * they are the user's (`unwalkedInHome`; another account's is named as any
 * other), leaves the home's `uv` to its own judgment
 * (`walkToolEnvironment`), and, pins checkout containers without entering them. */
async function walkFolder(handle: fs.promises.FileHandle, logical: string, role: FolderRole, run: PassRun): Promise<void> {
  const anchor = openDirectoryPath(handle.fd, logical);
  for (const name of await fs.promises.readdir(anchor)) {
    // Judged on its own, before anything in it changes (`judgeToolEnvironment`).
    if (run.home && logical === run.root && name === TOOLS_DIR) continue;
    await visitEntry(anchor, logical, name, role, run);
  }
}

/* One entry of the folder open at `anchor`, as `walkFolder` says. */
async function visitEntry(anchor: string, logical: string, name: string, role: FolderRole, run: PassRun): Promise<void> {
  const entry = path.join(anchor, name);
  const logicalEntry = path.join(logical, name);
  try {
    // Its daemon answers an lstat there as it likes, or never (`isFuseMountOfAnotherAccount`).
    if (await run.othersFuse.has(logicalEntry)) return takeOthersFuseTop(run, logicalEntry);
    throwIfPastPathMax(anchor, name);
    const seen = await fs.promises.lstat(entry, { bigint: true });
    // A mount made since the table was read, which sits on another device as any mount does.
    if ((seen.dev !== run.dev || run.mountPoints.has(logicalEntry)) && (await isOthersFuseTopNow(logicalEntry, run.platform, run.directory))) return takeOthersFuseTop(run, logicalEntry);
    const owner = await ownerOfEntry(run, entry, logical, seen);
    if (owner === 'roots-unread') {
      run.rootsUnread.push(logicalEntry);
      run.skipped += 1;
      return;
    }
    if (owner === 'another-accounts') {
      if (!run.home) leaveUnchecked(run, { refusal: 'another-owner', entry: logicalEntry });
      else if (seen.dev === run.dev && !run.mountPoints.has(logicalEntry)) run.foreign.push(logicalEntry);
      return;
    }
    if (seen.dev !== run.dev || run.mountPoints.has(logicalEntry)) return;
    if (run.home && logical === run.root && unwalkedInHome(name)) return;
    if (seen.isSymbolicLink()) return;
    if (role === 'legacy-anton' && isForeignHardLinkCandidate(seen, run.hardLinksProtected)) {
      await rewriteAsSingleNameAsync(entry, seen);
      run.changed += 1;
      return;
    }
    let mode = Number(seen.mode) & MODE_BITS;
    const wanted = wantedMode(role, name, seen, run.hardLinksProtected);
    if (wanted !== null && wanted !== mode && !seen.isDirectory() && seen.nlink > 1n) {
      /* A chmod would change the mode at every name, one outside the folder
       * included. A regular file its owner can read gets a copy of its own;
       * a FIFO, a socket or a device, or a file its owner can't read, has no
       * bytes to copy, and stays as it is. */
      if (seen.isFile() && (mode & OWNER_READ) !== 0) {
        await rewriteAsSingleNameAsync(entry, seen, wanted);
        run.changed += 1;
      } else {
        run.skipped += 1;
      }
      return;
    }
    if (wanted !== null && wanted !== mode) {
      const outcome = await chmodSeenEntry(entry, seen, wanted);
      if (outcome === 'replaced') return;
      if (outcome === 'not-kept') run.skipped += 1;
      else {
        run.changed += 1;
        mode = wanted;
      }
    }
    if (seen.isDirectory() && !holdsCheckouts(role, name)) {
      await enterFolder(entry, logicalEntry, seen, mode, childRole(role, name), run);
    }
  } catch (err) {
    recordFailure(run, err, logicalEntry);
  }
}

/* Takes the entry at `entry`, the top of a FUSE mount another account made,
 * as that account's, never looked at: the home pass names it
 * (`PassRun.foreign`), with a refusal that says to unmount it
 * (`PassRun.othersMounts`), and any other pass leaves it unchecked, and
 * where it refuses what it leaves unchecked, refuses with
 * `others-fuse-mount` (`othersFuseTopRefused`). */
function takeOthersFuseTop(run: PassRun, entry: string): void {
  if (!run.home) return leaveUnchecked(run, { refusal: 'others-fuse-mount', entry });
  if (!run.foreign.includes(entry)) run.foreign.push(entry);
  run.othersMounts.add(entry);
}

async function enterFolder(entry: string, logical: string, seen: fs.BigIntStats, mode: number, role: FolderRole, run: PassRun): Promise<void> {
  // A folder its owner can't list or search, or whose open the kernel denies (`DENIED_CODES`).
  const unlistable = () => leaveUnchecked(run, { refusal: 'unlistable', entry: logical });
  if ((mode & OWNER_LIST_AND_SEARCH) !== OWNER_LIST_AND_SEARCH) return unlistable();
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(entry, openNoFollowFlags(fs.constants.O_DIRECTORY));
  } catch (err) {
    const code = errorCode(err);
    if (code === 'ELOOP' || code === 'ENOTDIR') return;
    if (!DENIED_CODES.has(code ?? '')) throw err;
    return unlistable();
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.dev !== seen.dev || opened.ino !== seen.ino || opened.uid !== seen.uid) {
      throw new Error('A directory changed during its permission upgrade');
    }
    if (role === 'private-tree') await closeFolder(handle, logical, opened, run);
    await walkFolder(handle, logical, role, run);
  } finally {
    await handle.close();
  }
}

/* A `private-tree` pass closes each folder it enters, its root included,
 * before it lists it: a folder with group or other bits keeps only its
 * owner's (`mode & 0o700`), set through the descriptor it lists the folder by,
 * as anton's and cowork-server's walks set them. A folder made under a umask
 * of 002 is 0775, and another account that already holds a working folder or
 * a descriptor inside it could otherwise still add entries there after the
 * walk. A descriptor already open stays open, but the kernel checks the
 * folder's own mode at each create or lookup through it. A mode the
 * filesystem refuses (MODES_NOT_KEPT_CODES) counts as skipped, and so does
 * one it reports as set but doesn't keep, with the pin's `mode_not_kept`
 * warning; any other chmod error throws. */
async function closeFolder(handle: fs.promises.FileHandle, logical: string, seen: fs.BigIntStats, run: PassRun): Promise<void> {
  const mode = Number(seen.mode) & MODE_BITS;
  if ((mode & GROUP_AND_OTHER) === 0) return;
  const wanted = mode & OWNER_BITS;
  if ((await chmodOrNotKept(() => handle.chmod(wanted))) === 'not-kept') {
    run.skipped += 1;
    return;
  }
  if ((Number((await handle.stat({ bigint: true })).mode) & MODE_BITS) !== wanted) {
    warnModesNotKept(logical, 'mode_not_kept');
    run.skipped += 1;
    return;
  }
  run.changed += 1;
}

/* A marker's names, in order. When the first name holds anything but the
 * user's marker, such as a folder of the user's or a file another account
 * planted, the marker goes to the second, so that entry never makes the pass
 * run again at every launch. */
function markerNames(marker: string): string[] {
  return [marker, `${marker}.done`];
}

/* What every one-time marker holds: when its pass finished. */
interface MarkerBody {
  tightenedAt: string;
}

const MARKER_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/* A marker's body is some 40 bytes. A larger file at a marker's name is no
 * marker, and is never read whole. */
const MARKER_MAX_BYTES = 256;

function markerContent(): string {
  const body: MarkerBody = { tightenedAt: new Date().toISOString() };
  return `${JSON.stringify(body)}\n`;
}

function isMarkerBody(text: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
  const { tightenedAt } = parsed as Partial<MarkerBody>;
  return Object.keys(parsed).length === 1 && typeof tightenedAt === 'string' && MARKER_INSTANT.test(tightenedAt);
}

/* What a new 0600 file this process makes in `folder`, never through a link,
 * reports for its owner and mode, or null when no probe can be made, as where
 * the kernel would cut its name short (`throwIfPastPathMax`). The probe is
 * removed again. */
async function newFileProbe(folder: string): Promise<{ uid: number; mode: number } | null> {
  const name = `.cowork-mode-probe-${crypto.randomBytes(6).toString('hex')}`;
  const probe = path.join(folder, name);
  let handle: fs.promises.FileHandle;
  try {
    throwIfPastPathMax(folder, name);
    handle = await fs.promises.open(probe, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  } catch {
    return null;
  }
  try {
    const seen = await handle.stat();
    return { uid: seen.uid, mode: seen.mode };
  } catch {
    return null;
  } finally {
    await handle.close();
    await fs.promises.rm(probe, { force: true });
  }
}

/* Whether files made in `folder` keep the mode they are made with. A
 * filesystem that keeps no modes, such as exFAT or FAT on macOS, WSL's /mnt/c
 * or vfat mounted with fmask 0022, reports group or other bits on every file,
 * a new 0600 one included. Where modes are kept, no other account can make the
 * user's new file report such bits: only its owner can chmod it. True when no
 * probe can be made (`newFileProbe`), so a marker with such bits then doesn't
 * count, and the legacy pass removes scratchpad folders others could write. */
async function filesKeepModes(folder: string): Promise<boolean> {
  const probe = await newFileProbe(folder);
  return probe === null || (probe.mode & GROUP_AND_OTHER) === 0;
}

/* Whether `file` is the user's marker. All of these must hold:
 * - it is a regular file with one name;
 * - the user owns it: on POSIX its owner is `uid`;
 * - on POSIX, it has no group or other mode bits, where the filesystem keeps
 *   modes (`filesKeepModes`);
 * - it holds the marker's own JSON body (`MarkerBody`).
 * Another account that could write the folder before it was private could have
 * planted a file at a marker's name, or renamed one of the user's own files to
 * it, to skip the pass for good. On POSIX another account can neither chmod
 * the user's file nor write into one it can't open, so a renamed file of the
 * user's fails the mode or the body check. Where the filesystem keeps no
 * modes, no mode decides who can write there, so the mode is not checked.
 * On Windows, where lstat reports no owner and modes do nothing
 * (`WINDOWS_MARKER`), the caller judges the owner (`windowsMarker`), or has
 * just checked every entry, and a renamed file of the user's is caught by the
 * walk that runs whenever the folder above had to be closed (`closedThisRun`).
 * On a POSIX filesystem that records no owner, every entry reports the same
 * foreign one, so `uid` is null there and only the owner condition is left
 * out.
 *
 * The name is lstat'ed first, never following a link, and the descriptor
 * opened after it must be that same file. The open alone would not do: Node
 * has no O_NOFOLLOW on Windows, so there the open follows a link. Before
 * macOS 27, a name the kernel would cut short or refuse in its `/.vol` path
 * is no marker (`throwIfPastPathMax`): one cut short would read another name. */
async function isOwnMarker(file: string, owner: MarkerOwner): Promise<boolean> {
  return checkMarker(file, owner, 'read');
}

async function checkMarker(file: string, { uid, checkModes }: MarkerOwner, action: 'read' | 'invalidate'): Promise<boolean> {
  let named: fs.BigIntStats;
  try {
    throwIfPastPathMax(path.dirname(file), path.basename(file));
    named = await fs.promises.lstat(file, { bigint: true });
  } catch {
    return false;
  }
  if (!named.isFile()) return false;
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(file, openNoFollowFlags(0));
  } catch {
    return false;
  }
  let groupOrOther: boolean;
  try {
    const seen = await handle.stat({ bigint: true });
    if (seen.dev !== named.dev || seen.ino !== named.ino) return false;
    if (!seen.isFile() || (action === 'read' && seen.nlink !== 1n) || seen.size > BigInt(MARKER_MAX_BYTES)) return false;
    if (uid !== null && seen.uid !== uid) return false;
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(MARKER_MAX_BYTES), 0, MARKER_MAX_BYTES, 0);
    if (!isMarkerBody(buffer.subarray(0, bytesRead).toString('utf8'))) return false;
    groupOrOther = (Number(seen.mode) & GROUP_AND_OTHER) !== 0;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
  if (action === 'invalidate') {
    // Do not let a hard-link split or chmod promote an invalid receipt to a
    // valid one. Unlink just this reserved name and leave any other name alone.
    const current = await fs.promises.lstat(file, { bigint: true });
    if (current.dev !== named.dev || current.ino !== named.ino) throw new ChangedWhileChecked(file);
    await fs.promises.unlink(file);
    return true;
  }
  return !checkModes || !groupOrOther || !(await filesKeepModes(path.dirname(file)));
}

/* Whose file counts as a marker (`isOwnMarker`): one `uid` owns, or any
 * owner when `uid` is null; and with no group or other bits, when `checkModes`
 * is set and the filesystem keeps modes. */
interface MarkerOwner {
  uid: bigint | null;
  checkModes: boolean;
}

const WINDOWS_MARKER: MarkerOwner = { uid: null, checkModes: false };

async function hasMarker(anchor: string, marker: string, owner: MarkerOwner): Promise<boolean> {
  for (const name of markerNames(marker)) {
    if (await isOwnMarker(path.join(anchor, name), owner)) return true;
  }
  return false;
}

/** The names `checkPrivateTreeOnce` may record its marker under, inside `dir`.
 *  On Windows the caller reads their owners with the folder's other owners
 *  (`restrictToOwnerOnWindows`'s `alsoRead`), so the check needs no owner read
 *  of its own. */
export function privateTreeMarkers(dir: string): string[] {
  return markerNames(HARD_LINKS_CUT_MARKER).map((name) => path.join(dir, name));
}

/* The names the Windows home walk may record its marker under, inside `home`
 * (`walkHomeOnWindows`), whose owners `restrictToOwnerOnWindows` reads once
 * the home's list is on. */
function homePassMarkers(home: string): string[] {
  return markerNames(PRIVATE_MODES_MARKER).map((name) => path.join(home, name));
}

/* What the marker names hold on Windows: a marker that counts, none, or a
 * marker-shaped file whose owner Windows would not show the user, which is
 * refused as possibly another account's. A marker counts only with an owner
 * `isAcceptedOwner` accepts, as `owners` judged it, or anywhere the volume
 * records no owner (`compareOwners` false). A name `owners` holds no verdict
 * for doesn't count, so the walk runs and checks it. */
type WindowsMarker = { kind: 'counts' } | { kind: 'absent' } | ({ kind: 'refused' } & RefusedEntry);

async function windowsMarker(markers: readonly string[], owners: ReadonlyMap<string, OwnerVerdict>, compareOwners: boolean): Promise<WindowsMarker> {
  for (const file of markers) {
    if (!(await isOwnMarker(file, WINDOWS_MARKER))) continue;
    if (!compareOwners) return { kind: 'counts' };
    const verdict = owners.get(file);
    if (verdict === 'owner-unreadable') return { kind: 'refused', refusal: 'owner-unreadable', entry: file };
    if (verdict === 'accepted') return { kind: 'counts' };
  }
  return { kind: 'absent' };
}

/* At the first marker name that is free. A name that already holds the user's
 * marker counts as written; anything else there, a file another account owns
 * included, is never taken for the marker. Before macOS 27, a name the kernel
 * would cut short in its `/.vol` path fails with ENAMETOOLONG
 * (`throwIfPastPathMax`), so the marker is never written under another name,
 * and the pass reports itself incomplete. */
async function writeMarker(anchor: string, marker: string, owner: MarkerOwner): Promise<void> {
  const content = markerContent();
  for (const name of markerNames(marker)) {
    const file = path.join(anchor, name);
    throwIfPastPathMax(anchor, name);
    try {
      await fs.promises.writeFile(file, content, { mode: 0o600, flag: 'wx' });
      return;
    } catch (err) {
      if (errorCode(err) !== 'EEXIST') throw err;
      if (await isOwnMarker(file, owner)) return;
    }
  }
  throw new Error('Another entry holds every marker name');
}

/* A one-time pass. `home`: the home pass, which skips checkouts and leaves
 * the home's `uv` for last (`walkPassTree`), removes the tool environment
 * there when others could write it and the OTA UI cache, and never enters
 * `.moved-aside`. `takesRootsEntries`: the pass takes an entry root made as
 * the user's, and a link of root's or an administrator's by its resolution,
 * and passes over what it reads nothing from (`ownerOfEntry`). */
interface OncePass {
  marker: string;
  role: FolderRole;
  home: boolean;
  takesRootsEntries: boolean;
  uncheckedEntries: UncheckedEntries;
  skippedEvent: string;
  incompleteEvent: string;
}

/* The one-time pass over the folder at `dir`, behind `pass.marker`. It stays on
 * the folder's device, never follows a link, and never enters anything another
 * account owns or a folder it can't list; `pass.uncheckedEntries` says what
 * then. Folders are tightened before their contents are read, so no other
 * account can swap an entry below a folder the pass has reached. With
 * `ignoreMarker`, a marker already there does not stop the pass. Without
 * `compareOwners`, for a filesystem that records no owner, it compares no
 * owner and still makes its cuts. It never rejects: a failure is logged and
 * returned. */
async function runOncePass(
  dir: string,
  pass: OncePass,
  { ignoreMarker = false, compareOwners = true, platform = process.platform }: { ignoreMarker?: boolean; compareOwners?: boolean } & PlatformOption = {},
): Promise<OncePassResult> {
  const run: PassRun = {
    external: externalBudget(),
    platform,
    uid: 0n,
    dev: 0n,
    root: dir,
    mountPoints: new Set(),
    othersFuse: NO_FUSE_MOUNTS,
    compareOwners,
    hardLinksProtected: false,
    home: pass.home,
    takesRootsEntries: pass.takesRootsEntries,
    rootsUnread: [],
    directory: directoryOnce(platform),
    uncheckedEntries: pass.uncheckedEntries,
    unchecked: 0,
    firstUnchecked: null,
    foreign: [],
    othersMounts: new Set(),
    changed: 0,
    skipped: 0,
    failures: 0,
    firstFailure: null,
  };
  const incomplete = (failure: CheckFailure, err: unknown): OncePassResult => {
    diagnostic(LOGGER, 'WARNING', pass.incompleteEvent, '[private-files] could not finish a one-time pass; it runs again next launch', { count: run.failures }, err);
    return { kind: 'incomplete', changed: run.changed, failures: run.failures, failure };
  };
  let root = dir;
  // Named under `dir`, as the caller knows it, rather than under its real path.
  const underDir = (entry: string) => path.join(dir, path.relative(root, entry));
  let rootHandle: fs.promises.FileHandle | undefined;
  try {
    try {
      root = await fs.promises.realpath(dir);
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return { kind: 'skipped', reason: 'missing' };
      throw err;
    }
    rootHandle = await fs.promises.open(root, openNoFollowFlags(fs.constants.O_DIRECTORY));
    const rootStat = await rootHandle.stat({ bigint: true });
    run.uid = BigInt(currentUid());
    run.dev = rootStat.dev;
    if (compareOwners && rootStat.uid !== run.uid) return { kind: 'skipped', reason: 'another-owner' };
    const anchor = openDirectoryPath(rootHandle.fd, root);
    run.root = root;
    const markerOwner: MarkerOwner = { uid: compareOwners ? run.uid : null, checkModes: true };
    if (!ignoreMarker && (await hasMarker(anchor, pass.marker, markerOwner))) return { kind: 'already-tightened' };
    ({ mountPoints: run.mountPoints, othersFuse: run.othersFuse } = await linuxMountsBelow(root, platform, run.directory));
    if (pass.home && (await run.othersFuse.has(root))) return refuseHomeOnOthersFuse({ top: root, mount: true });
    if (pass.home) await nameOthersFuseInHome(run);
    // Neither accepted name can become evidence of success while this walk
    // is still in progress. Keep unrelated files and other owners' entries.
    let discarded = false;
    for (const name of markerNames(pass.marker)) {
      const logical = path.join(root, name);
      if (run.mountPoints.has(logical) || await run.othersFuse.has(logical)) continue;
      if (await checkMarker(path.join(anchor, name), markerOwner, 'invalidate')) discarded = true;
    }
    if (discarded) await rootHandle.sync();
    run.hardLinksProtected = await hardLinksAreProtected();
    // This pass judges the home's `uv` afresh, unless the start is judging it now.
    if (pass.home && toolEnvironmentJudgments.get(root)?.made) toolEnvironmentJudgments.delete(root);
    // No pin closes this root, as `pinPrivateDir` closes a home.
    if (pass.role === 'private-tree') await closeFolder(rootHandle, root, rootStat, run);
    if (pass.role === 'legacy-anton') {
      const unremoved = await removeOpenScratchpadFolders(rootHandle, root, anchor, run);
      if (unremoved !== null) return { kind: 'refused', refusal: 'cannot-remove-shared-folder', entry: path.join(dir, unremoved) };
    }

    try {
      await walkPassTree(rootHandle, root, pass, run);
    } catch (err) {
      recordFailure(run, err, root);
    }

    if (run.foreign.length > 0) {
      const refusal = foreignEntriesRefusal(run.foreign, { named: underDir, mounts: run.othersMounts });
      logForeignEntries(run.foreign, root);
      return { kind: 'refused', refusal: 'another-owner-in-home', entry: refusal.entry, named: refusal.named };
    }
    if (run.firstUnchecked !== null && (pass.uncheckedEntries.kind === 'refuse' || run.firstUnchecked.refusal === 'external-link-unchecked')) {
      const entry = underDir(run.firstUnchecked.entry);
      return run.firstUnchecked.refusal === 'others-fuse-mount' ? othersFuseTopRefused(entry) : { kind: 'refused', refusal: run.firstUnchecked.refusal, entry };
    }
    if (run.firstFailure !== null) {
      const { err, entry } = run.firstFailure;
      return incomplete({ kind: 'entry', entry: underDir(entry), code: errorCode(err) ?? null }, err);
    }
    if (run.skipped > 0) {
      diagnostic(LOGGER, 'WARNING', pass.skippedEvent, '[private-files] left some entries as they are; the folders above them are private', { count: run.skipped });
    }
    if (run.rootsUnread.length > 0) {
      // A file of root's that another account could write may still be read by the sidecar, so the warning claims nothing about readers.
      diagnostic(LOGGER, 'WARNING', 'private_files_left_entries_root_owns_that_the_user_cannot_read', '[private-files] left entries root or an administrator owns as they are, since they don’t count as yours: you can’t read them or what they lead to, a group only you and administrators are in can write them or what they lead to, or they lead to no file or to one that is neither a file nor a folder. Ask an administrator to check the listed entries', {
        count: run.rootsUnread.length,
        entries: run.rootsUnread.slice(0, NAMED_ENTRIES_CAP).map((entry) => path.relative(root, entry)),
      });
    }
    if (run.firstUnchecked !== null && pass.uncheckedEntries.kind === 'unmarked') {
      diagnostic(LOGGER, 'WARNING', pass.uncheckedEntries.event, '[private-files] left entries a one-time pass could not check and recorded no marker; it runs again next launch', { count: run.unchecked });
      return { kind: 'left-unchecked', changed: run.changed, skipped: run.skipped, unchecked: run.unchecked };
    }
    try {
      await writeMarker(anchor, pass.marker, markerOwner);
    } catch (err) {
      run.failures += 1;
      return incomplete({ kind: 'marker', code: errorCode(err) ?? null }, err);
    }
    return { kind: 'tightened', changed: run.changed, skipped: run.skipped };
  } catch (err) {
    run.failures += 1;
    return incomplete({ kind: 'entry', entry: dir, code: errorCode(err) ?? null }, err);
  } finally {
    await rootHandle?.close();
  }
}

/* The home pass's refusal of a home at or below `top`, the top of a FUSE
 * mount another account made (`isFuseMountOfAnotherAccount`), which it names
 * and says to unmount (`others-fuse-mount`), as every pin and the sidecar's
 * start name it; a link on the way named in a top's place (`topInPlaceOf`)
 * is no mount, and refuses as `another-owner`. The pass finds such a home
 * before any lookup of it (`othersFuseFound`), so whatever owner, mode,
 * marker or error that account's daemon gives there: everything Cowork
 * reads or writes in the home goes to that daemon. So the
 * home counts as that account's folder, as the pin refuses one another
 * account owns. Every pin of it refuses it too, and so does the sidecar's
 * start, each by the same reading of the mount table (`refusalOfHome`,
 * `toolEnvironmentRefusal`), whether or not this pass has run. A home not
 * made yet beside such a top keeps the name whose making lets the check go
 * on (`OthersFuseFound.missing`), as every pin's refusal keeps it. */
function refuseHomeOnOthersFuse({ top, mount, missing }: OthersFuseFound): OncePassResult {
  return mount ? othersFuseTopRefused(top, missing) : { kind: 'refused', refusal: 'another-owner', entry: top };
}

/* A pass's refusal for `top`, the top of a FUSE mount another account made,
 * which names it as one of the refusal's mounts (`NamedEntries.mounts`),
 * says to unmount it, and keeps `missing`, the name not made yet whose
 * making lets the check go on, as `othersFuseTopRefusal` does. */
function othersFuseTopRefused(top: string, missing?: string): OncePassResult {
  const named = { entries: [top], count: 1 };
  const refused = { kind: 'refused', refusal: 'others-fuse-mount', entry: top, named: { ...named, mounts: named } } as const;
  return missing === undefined ? refused : { ...refused, missing };
}

/* Names in `run.foreign`, straight from the mount table, the top of each FUSE
 * mount another account made below the home (`PassRun.othersFuse`), so the
 * pass never looks at one (`visitEntry`): that account's daemon answers a
 * lookup there as it likes, and could fail or stall the pass's lstat, and a
 * mount below a folder the pass never enters, as `.claude-mindshub/tasks`,
 * would go unseen. It leaves one at or below the home's `uv`, which the
 * verdict on `uv` judges (`judgeToolEnvironment`), and one below a name the
 * pass never enters (`unwalkedInHome`), which nothing reads except through a
 * link of root's, whose look takes such a mount as that account's entry
 * (`judgeFolderOutside`, `resolveRootsLink`). It records them at once, so the
 * sidecar's start refuses the home before the walk ends
 * (`recordForeignEntries`). */
async function nameOthersFuseInHome(run: PassRun): Promise<void> {
  for (const mountPoint of await run.othersFuse.where((mountPoint) => othersFuseNamedInHome(run.root, mountPoint))) takeOthersFuseTop(run, mountPoint);
  if (run.foreign.length > 0) recordForeignEntries(run.root, foreignEntriesRefusal(run.foreign, { mounts: run.othersMounts }));
}

/* Whether the home pass names the top of a FUSE mount another account made,
 * at the real path `mountPoint`, as that account's entry in the home at the
 * real path `root` (`nameOthersFuseInHome`): it sits in the home
 * (`othersFuseInHome`), but not at or below its `uv`, which the verdict on
 * `uv` judges (`judgeToolEnvironment`). */
function othersFuseNamedInHome(root: string, mountPoint: string): boolean {
  const tools = path.join(root, TOOLS_DIR);
  return othersFuseInHome(root, mountPoint) && mountPoint !== tools && !mountPoint.startsWith(tools + path.sep);
}

/* Whether the top of a FUSE mount another account made, at the real path
 * `mountPoint`, sits in the home at the real path `root` where Cowork reads,
 * writes or runs anything: below the home, but not below a name the pass
 * never enters (`unwalkedInHome`), as a `uv` the pass moved out of the way.
 * The sidecar's start refuses the home for each one (`startRefusalOfHome`),
 * one at or below `uv` included, which the verdict on `uv` judges only while
 * the home's marker is missing. */
function othersFuseInHome(root: string, mountPoint: string): boolean {
  if (!mountPoint.startsWith(root + path.sep)) return false;
  const [first, ...below] = path.relative(root, mountPoint).split(path.sep);
  return !(below.length > 0 && unwalkedInHome(first));
}

/* The walk of a one-time pass from its open root. The home pass visits every
 * entry outside the checkouts folders and the home's `uv` first. When it finds
 * entries another account owns there, it records them at once
 * (`recordForeignEntries`), so the sidecar's start, and the window's load of
 * the OTA UI cache (`checkServableSlot` in ui-updater.ts), refuse the home from
 * then on.
 * Then it judges `uv` and moves it away or walks it (`walkToolEnvironment`),
 * and removes the OTA UI cache (`discardUiCache`). */
async function walkPassTree(rootHandle: fs.promises.FileHandle, root: string, pass: OncePass, run: PassRun): Promise<void> {
  await walkFolder(rootHandle, root, pass.role, run);
  if (!run.home) return;
  if (run.foreign.length > 0) recordForeignEntries(root, foreignEntriesRefusal(run.foreign, { mounts: run.othersMounts }));
  await walkToolEnvironment(rootHandle, root, run);
  await discardUiCache(rootHandle, root, run);
}

/* The mounts a pass or a judgment of a folder on Linux takes account of
 * (`linuxMountsBelow`): every mount point below the folder, which it never
 * enters, and the FUSE mounts another account made anywhere in the table
 * (`OthersFuse`), in the folder and outside it, since a link of root's can
 * lead outside to one, as on root's 0777 folder, which fusermount lets any
 * account mount on, and whose daemon then reports root's owner and mode there
 * (`resolveRootsLink`, `judgeFolderOutside`). */
interface MountsBelow {
  mountPoints: ReadonlySet<string>;
  othersFuse: OthersFuse;
}

/* The FUSE mounts on top in the Linux mount table that another account made
 * (`isFuseMountOfAnotherAccount`), by their mount points. Each mount whose
 * maker is neither the user nor root (`fuseMountCandidates`) is asked whether
 * its maker counts like root only when a check meets its mount point, by
 * `has`, or by `where` for the mount points it picks, so the account
 * directory is read only then: on a computer another person is signed in to,
 * the table always lists that person's desktop mounts, such as
 * `/run/user/<uid>/gvfs`, which no pass or judgment meets. */
interface OthersFuse {
  has(mountPoint: string): Promise<boolean>;
  /* The mount points `pick` takes that are another account's, in order. */
  where(pick: (mountPoint: string) => boolean): Promise<string[]>;
  /* The top of such a mount that a lookup of `name` in the folder at
   * `folder` may reach, where that folder holds such a top as one of its
   * entries, whatever spelling of its path the look took, by the start
   * gate's rule (`reachAtAnEntry`), or null. Rejects with `HolderUnseen`
   * where a look at a folder that holds such a top fails and no other such
   * top decides (`firstHeld`). */
  reachedAt(folder: string, name: string): Promise<TopReached | null>;
}

/* `OthersFuse` of `lines`, the table's lines, reading the account directory
 * through `directory`. A look at a folder that holds such a mount's top is
 * kept for the pass or judgment that read the table (`FuseMountsSync.seen`). */
function othersFuseIn(lines: readonly MountInfoLine[], directory: DirectoryOnce): OthersFuse {
  const candidates = fuseMountCandidates(lines);
  const has = async (mountPoint: string): Promise<boolean> => {
    for (const mount of candidates.get(mountPoint) ?? []) {
      if (await isFuseMountOfAnotherAccount(mount, directory)) return true;
    }
    return false;
  };
  const where = async (pick: (mountPoint: string) => boolean): Promise<string[]> => {
    const found: string[] = [];
    for (const mountPoint of [...candidates.keys()].filter(pick).sort()) {
      if (await has(mountPoint)) found.push(mountPoint);
    }
    return found;
  };
  let placed: readonly PlacedTop[] | undefined;
  const tops: GateTops = { placed: () => placed!, seen: new Map(), walked: new Map() };
  const reachedAt = async (folder: string, name: string): Promise<TopReached | null> => {
    if (placed === undefined) {
      // The account directory is read only for a top that holds another one.
      const outers = new Set(await where((outer) => [...candidates.keys()].some((top) => isBelowFolder(top, outer))));
      placed = placedTops(candidates.keys(), (outer) => outers.has(outer));
    }
    const listings: Listings = new Map();
    const names = namesOf(folder);
    // Asked of a top the listings leave open only, as `othersAmong` asks it.
    const entries: PlacedTop[] = [];
    for (const entry of entryTopsOf(folder, tops)) {
      if (mayHold(names, entry, listings) && (await has(entry.top))) entries.push(entry);
    }
    return reachAtAnEntry(folder, name, entries, tops, listings, null);
  };
  return { has, where, reachedAt };
}

/* The mounts below the real path `root`, by their mount points, and the
 * FUSE mounts another account made anywhere in the table (`OthersFuse`). A
 * Linux bind mount, including a mount of a single file, can report the same
 * device as its parent, so its path is skipped before the initial mode pass
 * touches it. Each mount point the table lists counts (`mountsOnTop`), and
 * every FUSE line counts for another account's mount
 * (`fuseMountCandidates`). Where there is no /proc, no mount is
 * listed, and the device number the pass compares is the only boundary
 * (`directoryMountId`). Any other failure to read the table rejects, so the
 * pass reports itself incomplete rather than enter a mount it could have
 * listed. The account directory is read, through `directory`, only for a
 * FUSE mount whose account is neither the user nor root, and only once a
 * check meets its mount point. */
async function linuxMountsBelow(root: string, platform: NodeJS.Platform, directory: DirectoryOnce): Promise<MountsBelow> {
  const lines = await linuxMountTable(platform);
  const tops = mountsOnTop(lines);
  return { mountPoints: new Set([...tops.keys()].filter((mountPoint) => mountPoint.startsWith(root + path.sep))), othersFuse: othersFuseIn(lines, directory) };
}

/* One line of /proc/self/mountinfo: where the mount is, its filesystem type,
 * and its superblock options, which follow the `-` that ends the optional
 * fields. */
interface MountInfoLine {
  mountPoint: string;
  fsType: string;
  superOptions: readonly string[];
}

const MOUNT_TABLE = '/proc/self/mountinfo';

/* The lines of /proc/self/mountinfo on Linux, in its order; none off Linux
 * or where there is no /proc. Any other failure to read it rejects. */
async function linuxMountTable(platform: NodeJS.Platform): Promise<MountInfoLine[]> {
  if (platform !== 'linux') return [];
  let table: string;
  try {
    table = mountTableText(await fs.promises.readFile(MOUNT_TABLE));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return [];
    throw err;
  }
  return mountInfoLines(table);
}

/* `linuxMountTable`, read at once, for a check that must answer at once
 * (`fuseMountsSync`). Any other failure to read it throws. */
function linuxMountTableSync(platform: NodeJS.Platform): MountInfoLine[] {
  if (platform !== 'linux') return [];
  let table: string;
  try {
    table = mountTableText(fs.readFileSync(MOUNT_TABLE));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return [];
    throw err;
  }
  return mountInfoLines(table);
}

/* The text of the mount table's bytes `bytes`, read as UTF-8, with each
 * byte that is in no valid UTF-8 sequence kept as the lone surrogate U+DC00
 * plus that byte, as Python's `surrogateescape` reads it, and so as
 * cowork-server reads the table (`_mount_table_text`). A mount point another
 * account named can hold any byte but a slash and a NUL; read so, each such
 * byte is a character the start gate's message shows as `?`
 * (`shownInOneLine`), as cowork-server's shows it, where a plain UTF-8 read
 * would show U+FFFD. */
function mountTableText(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (Buffer.from(text, 'utf8').equals(bytes)) return text;
  let escaped = '';
  for (let at = 0; at < bytes.length; ) {
    const length = utf8SequenceLength(bytes, at);
    escaped += length === 0 ? String.fromCharCode(0xdc00 + bytes[at]) : bytes.toString('utf8', at, at + length);
    at += Math.max(length, 1);
  }
  return escaped;
}

/* The length of the valid UTF-8 sequence that starts at `at` in `bytes`, or
 * 0 where none does, as Python's UTF-8 codec takes it: no overlong form, no
 * surrogate, nothing past U+10FFFF, and no sequence cut short. */
function utf8SequenceLength(bytes: Buffer, at: number): number {
  const first = bytes[at];
  if (first < 0x80) return 1;
  let length: number;
  let low = 0x80;
  let high = 0xbf;
  if (first >= 0xc2 && first <= 0xdf) {
    length = 2;
  } else if (first >= 0xe0 && first <= 0xef) {
    length = 3;
    if (first === 0xe0) low = 0xa0;
    if (first === 0xed) high = 0x9f;
  } else if (first >= 0xf0 && first <= 0xf4) {
    length = 4;
    if (first === 0xf0) low = 0x90;
    if (first === 0xf4) high = 0x8f;
  } else {
    return 0;
  }
  if (at + length > bytes.length || bytes[at + 1] < low || bytes[at + 1] > high) return 0;
  for (let next = at + 2; next < at + length; next++) {
    if (bytes[next] < 0x80 || bytes[next] > 0xbf) return 0;
  }
  return length;
}

/* The lines of `table`, as /proc/self/mountinfo writes it: it escapes
 * whitespace and backslashes in its mount-point field. */
function mountInfoLines(table: string): MountInfoLine[] {
  const unescape = (field: string) => field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
  return table.split('\n').flatMap((line): MountInfoLine[] => {
    const fields = line.split(' ');
    if (!fields[4]) return [];
    const separator = fields.indexOf('-', 6);
    return [{ mountPoint: unescape(fields[4]), fsType: separator < 0 ? '' : fields[separator + 1] ?? '', superOptions: separator < 0 ? [] : (fields[separator + 3] ?? '').split(',') }];
  });
}

/* Each mount point of `lines`, with its last line there, for the set of
 * mount points the pass enters none of as a folder of its own. Which mount
 * sits on top at a point is not told here: root's `mount --move` of an
 * older mount onto a point keeps that mount's earlier place in the table,
 * so every FUSE line counts for another account's mount
 * (`fuseMountCandidates`). */
function mountsOnTop(lines: readonly MountInfoLine[]): Map<string, MountInfoLine> {
  return new Map(lines.map((line) => [line.mountPoint, line]));
}

/* Whether `mount`, a line of the Linux mount table, is a FUSE mount another
 * account made. fusermount lets any account that can write a folder mount
 * its own filesystem there, and the kernel records that account as the
 * mount's `user_id`; with `user_allow_other`, the user's processes then read
 * what that account serves, with whatever owner and mode its daemon reports,
 * as sshfs's `-o uid=` sets them. Root's mount, an administrator's, who can
 * already act as root (`countsLikeRoot`), and the user's own are no other
 * account's; a `user_id` that is no number, or none (`fuseMountMaker`), is.
 * The account directory is read, through `directory`, only for a `user_id`
 * that is neither the user's nor root's. Any other filesystem only root, or
 * the user through an fstab entry an administrator wrote, can mount. */
async function isFuseMountOfAnotherAccount(mount: MountInfoLine, directory: DirectoryOnce): Promise<boolean> {
  const maker = fuseMountMaker(mount);
  return maker !== null && (!/^\d+$/.test(maker) || !countsLikeRoot(BigInt(maker), await directory()));
}

/* Whether a line of the Linux mount table read again now at the real path
 * `mountPoint` is a FUSE mount another account made (`fuseMountCandidates`): for a
 * mount top that a pass or a judgment finds on another device, or where the
 * table listed another mount, after its first read of the table named no
 * such mount there, as one another account made since then
 * (`MountsBelow.othersFuse`). Btrfs's subvolumes sit on another device
 * without being mounts, so such an entry alone proves nothing. False off
 * Linux; rejects where the table can't be read, as the first read does. */
async function isOthersFuseTopNow(mountPoint: string, platform: NodeJS.Platform, directory: DirectoryOnce): Promise<boolean> {
  for (const mount of fuseMountCandidates(await linuxMountTable(platform)).get(mountPoint) ?? []) {
    if (await isFuseMountOfAnotherAccount(mount, directory)) return true;
  }
  return false;
}

/* `isFuseMountOfAnotherAccount`, for a check that must answer at once
 * (`isOthersFuseSync`). */
function isFuseMountOfAnotherAccountSync(mount: MountInfoLine, directory: () => AccountDirectory | null): boolean {
  const maker = fuseMountMaker(mount);
  return maker !== null && (!/^\d+$/.test(maker) || !countsLikeRoot(BigInt(maker), directory()));
}

/* The lines of `lines`, the mount table's, whose maker is neither the user
 * nor root (`fuseMountMaker`), by their mount points, each with every such
 * line in the table's order: those that may be another account's FUSE
 * mounts. Every line counts, not only the last at its mount point, which is
 * not always the mount on top: root's `mount --move` of an older mount onto a
 * point keeps that mount's earlier place in the table. So a FUSE mount
 * another account made counts at its mount point though a later line there,
 * as root's tmpfs, may hide it, which refuses where that later mount really
 * hides it, and fails closed. anton and cowork-server count every such line
 * too. */
function fuseMountCandidates(lines: readonly MountInfoLine[]): Map<string, MountInfoLine[]> {
  const candidates = new Map<string, MountInfoLine[]>();
  for (const line of lines) {
    if (fuseMountMaker(line) !== null) candidates.set(line.mountPoint, [...(candidates.get(line.mountPoint) ?? []), line]);
  }
  return candidates;
}

/* The account that made `mount`, a line of the Linux mount table, by the
 * `user_id` the kernel records for it, when it is a FUSE mount that neither
 * the user nor root made, or null. The kernel takes no FUSE mount without a
 * `user_id` and writes it for every one, so a FUSE line that names none is
 * one the table's reading lost, and its maker is the empty text, which is
 * no number and so another account's, as cowork-server takes it: a gap in
 * the reading never reads as the user's own mount. */
function fuseMountMaker(mount: MountInfoLine): string | null {
  if (!(mount.fsType === 'fuse' || mount.fsType === 'fuseblk' || mount.fsType.startsWith('fuse.'))) return null;
  const maker = mount.superOptions.find((option) => option.startsWith('user_id='))?.slice('user_id='.length) ?? '';
  return maker === String(currentUid()) || maker === '0' ? null : maker;
}

/* Unlike recursive rm, this removes only entries on the open home's mount.
 * Device numbers separate filesystems; Linux bind mounts of the same device
 * have distinct mount IDs in fdinfo. Refuse them before listing their contents.
 *
 * Null off Linux, and where Linux gives no mount ID: there is no /proc, or
 * fdinfo has no `mnt_id` line, as kernels before 3.15 and older gVisor
 * sandboxes give. Such a kernel gives none for any descriptor, so both sides
 * of each comparison are null, and the device number is the only boundary: a
 * bind mount of the same filesystem below a removed folder is removed with
 * it. Only root or the user can place a mount Cowork sees. Every other
 * failure to read fdinfo, such as EMFILE, rejects: read as no ID on both
 * sides, it would let a removal cross a mount the kernel could have named.
 * anton's and cowork-server's `_mount_id` take the same narrow case. */
async function directoryMountId(fd: number): Promise<string | null> {
  if (process.platform !== 'linux') return null;
  let info: string;
  try {
    info = await fs.promises.readFile(`/proc/self/fdinfo/${fd}`, 'utf8');
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null;
    throw err;
  }
  return /^mnt_id:\s*(\d+)$/m.exec(info)?.[1] ?? null;
}

async function removeOnHomeMount(
  parent: fs.promises.FileHandle, logicalParent: string, name: string, device: bigint,
  mountId: string | null,
): Promise<void> {
  const anchor = openDirectoryPath(parent.fd, logicalParent);
  throwIfPastPathMax(anchor, name);
  const entry = path.join(anchor, name);
  const logical = path.join(logicalParent, name);
  const seen = await lstatIfPresent(entry);
  if (!seen) return;
  const mounted = () => Object.assign(new Error(`Leaving mounted data at ${logical}`), { code: 'EBUSY' });
  if (seen.dev !== device) throw mounted();
  if (!seen.isDirectory()) {
    await fs.promises.unlink(entry);
    return;
  }
  const dir = await fs.promises.open(entry, openNoFollowFlags(fs.constants.O_DIRECTORY));
  try {
    const opened = await dir.stat({ bigint: true });
    if (opened.dev !== seen.dev || opened.ino !== seen.ino) throw new ChangedWhileChecked(logical);
    if (await directoryMountId(dir.fd) !== mountId) throw mounted();
    for (const child of await fs.promises.readdir(openDirectoryPath(dir.fd, logical))) {
      await removeOnHomeMount(dir, logical, child, device, mountId);
    }
  } finally {
    await dir.close();
  }
  await fs.promises.rmdir(entry);
}

/** Remove a managed POSIX tool or cache tree without crossing the mount of its parent. */
export async function removeTreeOnParentMount(entry: string): Promise<void> {
  let parent: fs.promises.FileHandle;
  let realParent: string;
  try {
    realParent = await fs.promises.realpath(path.dirname(entry));
    parent = await fs.promises.open(realParent, openNoFollowFlags(fs.constants.O_DIRECTORY));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return;
    throw err;
  }
  try {
    const seen = await parent.stat({ bigint: true });
    await removeOnHomeMount(parent, realParent, path.basename(entry), seen.dev, await directoryMountId(parent.fd));
  } finally {
    await parent.close();
  }
}

/** What the home pass decided about a home's `uv`, the sidecar's tool
 *  environment and its commands (`toolEnvironmentVerdict`). `kept`: no
 *  proven exposure, or nothing there. `discarded`: another account could
 *  write it, so it was moved out of the way to be removed, and the installer
 *  builds it again. `refused`: the sidecar must not start from it, for
 *  `refusal`: another account could write it and it could not be moved
 *  (`cannot-remove-shared-folder`), it could not be judged
 *  (`tool-environment-unchecked`), or the home is the top of a FUSE mount
 *  another account made (`others-fuse-mount`). */
export type ToolEnvironmentVerdict =
  | { kind: 'kept' }
  | { kind: 'discarded' }
  | { kind: 'refused'; refusal: PrivateFolderError };

/* The verdict on each home's `uv` in this process, by the home's real path,
 * and whether it is made: the home pass's, or the sidecar start's when it
 * judged first (`toolEnvironmentRefusal`). Each home pass forgets a verdict
 * that is made, and judges `uv` afresh. */
interface ToolEnvironmentJudgment {
  verdict: Promise<ToolEnvironmentVerdict>;
  made: boolean;
}

const toolEnvironmentJudgments = new Map<string, ToolEnvironmentJudgment>();

/* The verdict on `<home>/uv`, `home` a real path, made once for both the home
 * pass and the sidecar's start, whichever asks first. Never rejects. */
function toolEnvironmentVerdict(home: string, platform: NodeJS.Platform): Promise<ToolEnvironmentVerdict> {
  let judgment = toolEnvironmentJudgments.get(home);
  if (judgment === undefined) {
    const started: ToolEnvironmentJudgment = { verdict: Promise.resolve({ kind: 'kept' }), made: false };
    started.verdict = judgeToolEnvironment(home, platform).finally(() => {
      started.made = true;
    });
    toolEnvironmentJudgments.set(home, started);
    judgment = started;
  }
  return judgment.verdict;
}

/* Where the home pass moves an exposed `uv` before it removes it: a folder in
 * the home named this, then the instant the move ran and, where it can be
 * read, the device and inode. Nothing reads it, and the pass never enters it. */
const DISCARDED_TOOLS_PREFIX = '.cowork-discarded-uv-';

/* Judges the home's `uv`, the sidecar's tool environment and its commands,
 * before anything in it changes: uv writes that environment with the process
 * umask and no mode of its own, so under a umask of 002 an older build left it
 * group-writable, and another account could then have changed its Python
 * files in place, which no owner or mode shows later. A group-writable `uv`
 * in a group only the user is in is no exposure (`provenExposure`), and is
 * kept; so is one it could not read all of, or one on a filesystem that keeps
 * no modes, each with a warning. uv's own lock file there, which uv makes
 * with mode 0666 whatever the umask and never reads, is passed over
 * (`UV_LOCKS_IN_A_HOME`), or every pass that runs after a `uv tool install`
 * would remove that `uv`; the walk of a kept `uv` then tightens it as any
 * other file. A FUSE mount another account made at `uv` or anywhere below
 * it (`isFuseMountOfAnotherAccount`) is exposure, at its mount point, by the
 * mount table alone, before any lookup of `uv`, so whatever its daemon
 * answers there, an error or ENOENT included: fusermount lets any account
 * that can write a folder mount there. Any other mount at `uv` is kept as it
 * is, and not entered, since only root, or the user through an fstab entry an
 * administrator wrote, can make one, and the judgment never enters a mount
 * below `uv`. On proven exposure, it moves `uv` out of the
 * way in one rename through the open home, to a new name in the home
 * (`DISCARDED_TOOLS_PREFIX`): the parent stays the same, so the rename needs
 * no write access on `uv`, and what `uv` holds, such as a folder another
 * account owns or a mount, does not matter. Then it removes that folder as
 * far as it can, and each later launch tries again to remove what is left of
 * it when the user owns that folder (`removeDiscardedToolEnvironments`), which
 * fails for good where it holds what the user can't remove. When the rename
 * fails, as for a mount top or on EIO, every mode in `uv` stays as it was, so
 * the next launch judges it again, and the verdict refuses the sidecar's start
 * from it. A judgment that fails refuses the start too, and so does a home
 * that is the top of a FUSE mount another account made, whatever `uv`
 * holds, since that account's daemon serves it (`refuseHomeOnOthersFuse`).
 * It changes no mode. */
async function judgeToolEnvironment(home: string, platform: NodeJS.Platform): Promise<ToolEnvironmentVerdict> {
  const logical = path.join(home, TOOLS_DIR);
  let handle: fs.promises.FileHandle | undefined;
  try {
    const { mountPoints, othersFuse } = await linuxMountsBelow(home, platform, directoryOnce(platform));
    // Its daemon serves `uv` and what the installer writes there (`refuseHomeOnOthersFuse`).
    if (await othersFuse.has(home)) return { kind: 'refused', refusal: othersFuseTopRefusal({ top: home, mount: true }) };
    handle = await fs.promises.open(home, openNoFollowFlags(fs.constants.O_DIRECTORY));
    const homeStat = await handle.stat({ bigint: true });
    const anchor = openDirectoryPath(handle.fd, home);
    throwIfPastPathMax(anchor, TOOLS_DIR);
    // Before any lookup of `uv`, which that account's daemon answers as it likes.
    const [othersMount] = await othersFuse.where((mountPoint) => mountPoint === logical || mountPoint.startsWith(logical + path.sep));
    const source = path.join(anchor, TOOLS_DIR);
    // Never ask another account's FUSE daemon for the identity of its mount.
    const tools = await othersFuse.has(logical) ? undefined : await lstatIfPresent(source);
    let exposure: ProvenExposure;
    if (othersMount !== undefined) {
      exposure = { kind: 'exposed', entry: othersMount, reason: 'another-owner' };
    } else {
      if (tools === undefined || tools.dev !== homeStat.dev || mountPoints.has(logical)) return { kind: 'kept' };
      exposure = await provenExposure(source, { platform, named: logical, mountPoints, othersFuse, rootsEntries: 'root-made', uvLocks: { folders: UV_LOCKS_IN_A_HOME.folders.map((name) => path.join(logical, name)) } });
    }
    if (exposure.kind === 'not-proven') warnToolEnvironmentNotProven(home, exposure.entry);
    if (exposure.kind === 'modes-not-kept') warnModesNotKept(logical, 'modes_not_kept');
    if (exposure.kind !== 'exposed') return { kind: 'kept' };
    const expected = tools && `${tools.dev}:${tools.ino}`;
    const suffix = tools ? `-id-${tools.dev}-${tools.ino}` : '';
    const discarded = `${DISCARDED_TOOLS_PREFIX}${new Date().toISOString().replace(/[-:]/g, '')}${suffix}`;
    try {
      throwIfPastPathMax(anchor, discarded);
      const target = path.join(anchor, discarded);
      // A concurrent repair may have installed a replacement during the
      // exposure check. Only remove the entry we actually judged.
      if (expected && entryIdentity(source) !== expected) throw new ChangedWhileChecked(logical);
      await fs.promises.rename(source, target);
      if (expected && entryIdentity(target) !== expected) throw new ChangedWhileChecked(logical);
    } catch (err) {
      diagnostic(LOGGER, 'WARNING', 'private_files_could_not_move_a_tool_environment_another_account_could_write', '[private-files] could not move the sidecar’s tool environment, which another account could write, out of the way; it stays as it is, and the sidecar won’t start from it', { entry: path.relative(home, exposure.entry), reason: exposure.reason }, err);
      return { kind: 'refused', refusal: new PrivateFolderError('cannot-remove-shared-folder', logical, { cause: err }) };
    }
    diagnostic(LOGGER, 'WARNING', 'private_files_discarded_a_tool_environment_another_account_could_write', '[private-files] removed the sidecar’s tool environment, which another account could write under an older build; the installer builds it again', { entry: path.relative(home, exposure.entry), reason: exposure.reason });
    await removeDiscardedToolEnvironment(handle, home, discarded, homeStat.dev);
    return { kind: 'discarded' };
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'private_files_could_not_check_a_tool_environment', '[private-files] could not check whether another account could write the sidecar’s tool environment; the sidecar won’t start from it until it can', err);
    if (err instanceof PrivateFolderError && err.refusal === 'external-link-unchecked') return { kind: 'refused', refusal: err };
    return { kind: 'refused', refusal: new PrivateFolderError('tool-environment-unchecked', logical, { cause: err }) };
  } finally {
    await handle?.close();
  }
}

/* Removes `name`, a `uv` the home pass moved out of the way, from the home
 * open at `handle`, without crossing a mount (`removeOnHomeMount`). What it
 * can't remove, such as a folder another account owns that the user can't
 * empty, stays, unread, with a warning. Each later launch tries again when the
 * user owns `name` itself (`removeDiscardedToolEnvironments`); another
 * account's `uv` that the pass moved there stays, unread. That pass listed
 * the home before the move, so it never visits `name`: while its marker
 * holds, this warning is the only one that names it, and when it records no
 * marker, the next pass names it among that account's entries and refuses
 * the home. */
async function removeDiscardedToolEnvironment(handle: fs.promises.FileHandle, home: string, name: string, dev: bigint): Promise<void> {
  try {
    await removeOnHomeMount(handle, home, name, dev, await directoryMountId(handle.fd));
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'private_files_could_not_remove_a_discarded_tool_environment', '[private-files] could not remove all of a tool environment it moved out of the way; nothing reads it, and each later launch tries again when you own the folder', { entry: name }, err);
  }
}

/* Removes, as far as it can, each `uv` an earlier pass moved out of the way in
 * the home at `home` (`DISCARDED_TOOLS_PREFIX`), at every launch, before the
 * home pass reads its marker, except in a home the pass refuses first as the
 * top of a FUSE mount another account made (`tightenHomeOnce`), whose daemon
 * would answer each lookup here, or never. It removes only the user's own: an entry another
 * account owns at such a name stays where it is, and each pass that lists the
 * home names it as any other of that account's entries. The pass that moved
 * another account's `uv` there never visits the new name, so while that
 * pass's marker holds, only the warning of the launch that moved it names it
 * (`removeDiscardedToolEnvironment`). Never rejects. */
async function removeDiscardedToolEnvironments(home: string): Promise<void> {
  let handle: fs.promises.FileHandle;
  let real: string;
  try {
    real = await fs.promises.realpath(home);
    handle = await fs.promises.open(real, openNoFollowFlags(fs.constants.O_DIRECTORY));
  } catch {
    return;
  }
  try {
    const seen = await handle.stat({ bigint: true });
    const uid = BigInt(currentUid());
    const anchor = openDirectoryPath(handle.fd, real);
    for (const name of (await fs.promises.readdir(anchor)).filter((entry) => entry.startsWith(DISCARDED_TOOLS_PREFIX))) {
      throwIfPastPathMax(anchor, name);
      const entry = await lstatIfPresent(path.join(anchor, name));
      if (!entry || entry.uid !== uid) continue;
      // A different inode may have won the race at rename. Leave that
      // replacement alone on later launches too. Older names have no id.
      const expected = /-id-(\d+)-(\d+)$/.exec(name);
      if (expected && (expected[1] !== String(entry.dev) || expected[2] !== String(entry.ino))) continue;
      await removeDiscardedToolEnvironment(handle, real, name, seen.dev);
    }
  } catch (err) {
    diagnostic(LOGGER, 'WARNING', 'private_files_could_not_remove_a_discarded_tool_environment', '[private-files] could not remove all of a tool environment it moved out of the way; nothing reads it, and each later launch tries again when you own the folder', err);
  } finally {
    await handle.close();
  }
}

/* The home pass's step for the home's `uv`, once the store roots are done:
 * the verdict (`toolEnvironmentVerdict`), and a walk of a `uv` it keeps, as
 * any other entry of the home. A refused verdict counts as a failure of the
 * pass, so it writes no marker and runs again at the next launch, and changes
 * no mode in `uv`. */
async function walkToolEnvironment(rootHandle: fs.promises.FileHandle, root: string, run: PassRun): Promise<void> {
  const verdict = await toolEnvironmentVerdict(root, run.platform);
  if (verdict.kind === 'refused') return recordFailure(run, verdict.refusal, path.join(root, TOOLS_DIR));
  if (verdict.kind === 'kept') await visitEntry(openDirectoryPath(rootHandle.fd, root), root, TOOLS_DIR, 'store-root', run);
}

/**
 * Why the sidecar's start must not run from the tool environment in `home`,
 * its `uv`, or null. On a launch whose home pass has not finished
 * (`homePassIsDone`), the start waits for the verdict on `uv`
 * (`toolEnvironmentVerdict`), and when the pass has not reached `uv` yet, as
 * when the start stopped waiting for a slow pass (`HOME_PASS_WAIT_LIMIT_MS` in
 * home-pass-gate.ts), it makes that verdict itself, so a sidecar never starts
 * from a `uv` no one has judged. Past `limitMs` it refuses with
 * `tool-environment-unchecked`, as when an lstat in `uv` blocks on a dead
 * mount. A refused verdict refuses the start, for this launch only: it never
 * refuses the home (`recordRefusedHome`, `recordForeignEntries`), so Cowork
 * itself goes on. A home at or below the top of a FUSE mount another account
 * made is refused with `others-fuse-mount` first, at every start, before any
 * lookup there, since that account's daemon serves `uv` and answers such a
 * lookup as it likes, with an error included; and where the mount table
 * can't be read, with `mount-table-unread`, before any lookup there too
 * (`othersFuseRefusal`).
 *
 * On Windows the home walk judges `uv` (`walkHomeOnWindows`), after the
 * home's list and a listing of the home, and an owner read of `uv` that can
 * outlast the start's wait for the walk. While the boot step's walk of the
 * home has that verdict still to come (`expectToolEnvironmentVerdict`), the
 * start waits for it, and past `limitMs` refuses with
 * `tool-environment-unchecked` too. Then this is the refusal the walk
 * recorded when it could not remove `uv` (`cannot-remove-shared-folder`,
 * `HomeHold`), for this launch only too, or null.
 */
export async function toolEnvironmentRefusal(home: string, { platform = process.platform, limitMs }: PlatformOption & { limitMs: number }): Promise<PrivateFolderError | null> {
  const refusedHome = refusalOfHome(home, { platform }) ?? holdOfHome(home)?.foreignEntries ?? null;
  if (refusedHome !== null) return refusedHome;
  if (platform === 'win32') return toolEnvironmentRefusalOnWindows(home, limitMs);
  if (await homePassIsDone(home, { platform })) return null;
  let real: string;
  try {
    real = await fs.promises.realpath(home);
  } catch {
    return null;
  }
  const verdict = await withinLimit(toolEnvironmentVerdict(real, platform), limitMs);
  if (verdict === 'past-limit') return new PrivateFolderError('tool-environment-unchecked', path.join(real, TOOLS_DIR));
  return verdict.kind === 'refused' ? verdict.refusal : null;
}

/* `toolEnvironmentRefusal` on Windows: the walk's verdict on `<home>/uv`,
 * once it is made, or `tool-environment-unchecked` when it is still to come
 * past `limitMs`. */
async function toolEnvironmentRefusalOnWindows(home: string, limitMs: number): Promise<PrivateFolderError | null> {
  let real: string;
  try {
    real = fs.realpathSync.native(home);
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) return null;
    throw err;
  }
  const due = toolEnvironmentWalks.get(real);
  if (due !== undefined && (await withinLimit(due.judged, limitMs)) === 'past-limit') return new PrivateFolderError('tool-environment-unchecked', path.join(real, TOOLS_DIR));
  return startRefusalOfHome(real, { platform: 'win32' });
}

/* What `promise` resolves to, or `past-limit` when `limitMs` passes first. */
async function withinLimit<T>(promise: Promise<T>, limitMs: number): Promise<T | 'past-limit'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pastLimit = new Promise<'past-limit'>((resolve) => {
    timer = setTimeout(() => resolve('past-limit'), limitMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, pastLimit]);
  } finally {
    clearTimeout(timer);
  }
}

/* The OTA UI cache's folder in a home outside prod (`getCacheDir` in
 * ui-updater.ts). */
export const UI_CACHE_DIR = 'ui-cache';

/* Removes the home's OTA UI cache on the pass that first runs over the home,
 * whichever channel's build runs it, and the next update check downloads it
 * again. An older build left it as the umask made it, so under a umask of 002
 * another account could open a bundle file for writing, and a descriptor it
 * still holds writes after the check that runs before each load. The window
 * of the build whose home this is serves its bundled renderer until this pass
 * has run (`homePassIsHeld` in home-pass-gate.ts), and its updater writes
 * nothing there until then. An entry another account owns elsewhere in the
 * home does not stop the removal. One inside the cache, or the cache itself
 * when it is another account's, keeps the whole cache where it is, as the pass
 * keeps every such entry where it is; the home is then refused for that entry,
 * and the window serves its bundled renderer while the home is refused
 * (`checkServableSlot` in ui-updater.ts). A removal that fails counts as a
 * failure of the pass, so it writes no marker and the next launch removes the
 * cache again, and it keeps what is left of the cache held for the rest of
 * this launch (`uiCacheIsHeld`), so the window serves its bundled renderer
 * once the pass has settled too. */
async function discardUiCache(handle: fs.promises.FileHandle, root: string, run: PassRun): Promise<void> {
  const cache = path.join(root, UI_CACHE_DIR);
  if (run.foreign.some((entry) => entry === cache || entry.startsWith(cache + path.sep))) return;
  try {
    await removeOnHomeMount(handle, root, UI_CACHE_DIR, run.dev, await directoryMountId(handle.fd));
    releaseUiCache(root);
  } catch (err) {
    recordFailure(run, err, cache);
    if (errorCode(err) === 'ENOENT') releaseUiCache(root);
    else holdUiCache(root);
  }
}

/** Why another account can write an entry (`provenExposure`): another account
 *  owns it, one that neither is the user nor counts like root (root and the
 *  administrators), or, under `root-made`, root owns it in a way root alone
 *  can't have made it (`another-owner`); it has the other-write bit (`other-write`); or
 *  it has the group-write bit and its group has a member other than the user,
 *  root and the administrators (`group-write`), or a group whose members can't
 *  be listed (`group-unknown`). */
export type ExposureReason = 'another-owner' | 'other-write' | 'group-write' | 'group-unknown';

/** What `provenExposure` found at and below an entry:
 *  - `absent`: nothing is at its name.
 *  - `not-exposed`: no other account can write anything there.
 *  - `exposed`: another account can write `entry`, for `reason`.
 *  - `not-proven`: nothing it could read is exposed, but it could not read
 *    `entry`, the first such entry, so whether another account can write
 *    what is below it is not proven. The caller warns and keeps it.
 *  - `modes-not-kept`: it found an entry that reads as exposed, but the
 *    filesystem keeps no modes or records no owner, as exFAT, WSL's /mnt/c or
 *    an SMB share, where every entry reads that way. The caller uses it as it
 *    is, with a warning. */
export type ProvenExposure =
  | { kind: 'absent' }
  | { kind: 'not-exposed' }
  | { kind: 'exposed'; entry: string; reason: ExposureReason }
  | { kind: 'not-proven'; entry: string }
  | { kind: 'modes-not-kept' };

/** `provenExposure`'s options. `named`: the path the result names the entry
 *  by, and each entry below it, when `entry` is a path through an open folder
 *  (`openDirectoryPath`); `entry` itself by default. `mountPoints`: the mount
 *  points below it, by those names, which it never enters, as
 *  /proc/self/mountinfo lists them on Linux (`linuxMountsBelow`).
 *  `othersFuse`: the tops of the FUSE mounts another account made, by their
 *  real paths, which a link of root's that leads to or through one, and a
 *  look below a folder outside such a link leads to, take as that account's
 *  entries without looking at them (`resolveRootsLink`,
 *  `judgeFolderOutside`); none by default.
 *  `rootsEntries`: which of root's entries count as root's, not another
 *  account's. `every-entry`, the default, takes each one, as the rule for
 *  proven exposure does, which fits system files, where root's files often
 *  have many names, as macOS's /usr/bin shims do. `root-made` takes only
 *  what `rootMade` takes as made by root in a folder of the user's, which
 *  fits a folder the user owns, such as the home's `uv`: there root's file or
 *  link with another name, which on macOS any account can make in a folder it
 *  can write, and root's link whose resolution passes through a folder another
 *  account can write or leads to another account's entry
 *  (`resolveRootsLink`), count as another account's. `named` must then be a
 *  real path, since a link's relative target starts from its folder's.
 *  `uvLocks`: where the walk passes over uv's own lock files
 *  (`UvLockFolders`), none by default. */
export interface ExposureOptions extends PlatformOption {
  named?: string;
  mountPoints?: ReadonlySet<string>;
  othersFuse?: OthersFuse;
  rootsEntries?: 'every-entry' | 'root-made';
  uvLocks?: UvLockFolders;
}

/** The folders, by their names under `ExposureOptions.named`, that hold a
 *  lock file of uv's right in them, at `.lock`, which a `provenExposure` walk
 *  passes over (`isUvLockFile`), as uv's tool folder holds one. */
export interface UvLockFolders {
  folders?: readonly string[];
}

/* Whether the entry at `named`, which lstat read as `seen`, is a lock file
 * uv made where `uvLocks` says uv keeps them: a regular file of the user's
 * (`uid`), with one name, at `.lock` right in a folder of `uvLocks.folders`.
 * uv makes each with mode 0666, whatever the umask, so that every account
 * that shares the folder can take its lock, and only takes an flock on it:
 * it never reads or runs what the file holds, and with one name the file is
 * no other file the user runs. So another account that could write it
 * changes nothing the user runs, and the walk passes over it. A link or a
 * folder at such a name, a file there that has a second name or another
 * owner, and any other file, are judged as any entry is. */
function isUvLockFile(named: string, seen: fs.BigIntStats, uid: bigint, uvLocks: UvLockFolders): boolean {
  if (!seen.isFile() || seen.uid !== uid || seen.nlink !== 1n) return false;
  return path.basename(named) === '.lock' && (uvLocks.folders ?? []).includes(path.dirname(named));
}

/* The members of each group, and who counts as an administrator, as
 * `readAccountDirectory` read them. `members` holds each group's listed
 * members and every account whose primary group it is, by name, or null for a
 * group whose members can't all be named, as one with nested groups on macOS.
 * A group missing from `members` could not be listed. `administrators` holds
 * the accounts that count like root: every account with uid 0
 * and every member of the platform's administrator groups
 * (`ADMINISTRATOR_GROUPS`), listed or by primary group, by name, and
 * `administratorUids` holds their uids, 0 among them. */
interface AccountDirectory {
  user: string;
  members: ReadonlyMap<number, ReadonlySet<string> | null>;
  administrators: ReadonlySet<string>;
  administratorUids: ReadonlySet<number>;
}

/* The groups whose members can already act as root: macOS's `admin`, and on
 * Linux `sudo` (Debian, Ubuntu), `wheel` (Fedora, Arch) and `admin` (older
 * Ubuntu). */
const ADMINISTRATOR_GROUPS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['admin'],
  linux: ['sudo', 'wheel', 'admin'],
};

/* macOS's groups whose members opendirectoryd computes rather than lists, so
 * `dscl` names none of them, though every local account is in `everyone` and
 * `localaccounts`. */
const COMPUTED_GROUPS_ON_MACOS = ['everyone', 'localaccounts', 'netaccounts', 'authedusers', 'interactusers', 'netusers', 'consoleusers'] as const;

/* Whether `dscl /Search -read / SearchPath`, the search path of the policy
 * in effect, names a directory node beyond the local ones, as on a Mac bound
 * to Active Directory or LDAP, or one on the automatic policy that took an
 * LDAP server from DHCP, whose accounts the local node doesn't list. The
 * custom path (`CSPSearchPath`) is no such answer, since a Mac on the
 * automatic policy keeps it but doesn't search it. dscl gives the values on
 * the key's line, or each on an indented line of its own. An answer that
 * names no node, as `No such key: SearchPath`, which dscl prints with exit
 * status 0, counts as one that does, so the account directory is then
 * unknown. */
function searchesAnotherDirectory(searchPath: string): boolean {
  const value = /^SearchPath:(.*(?:\n[ \t].*)*)/m.exec(searchPath)?.[1] ?? '';
  const nodes = value.split(/\s+/).filter((word) => word.startsWith('/'));
  return nodes.length === 0 || nodes.some((node) => !node.startsWith('/Local/') && !node.startsWith('/BSD/'));
}

const ACCOUNT_READ_LIMITS = { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 };

/* The name services that `getent passwd` and `getent group` list whole: the
 * local files and systemd's own accounts. A directory service such as sss,
 * ldap or winbind lists only what it has cached, or nothing, by default. */
const NSSWITCH_CONF = '/etc/nsswitch.conf';
const LISTED_NAME_SERVICES = new Set(['files', 'compat', 'systemd', 'altfiles', 'extrausers', 'db']);

/* Whether /etc/nsswitch.conf, as `conf`, reads accounts or groups from a
 * service that `getent` may not list whole, as sssd with
 * `enumerate = false`, its default, does on a Linux host joined to Active
 * Directory or LDAP: a local group may then be the primary group of accounts
 * `getent passwd` doesn't show. */
function namesServiceGetentMayNotList(conf: string): boolean {
  for (const line of conf.split('\n')) {
    const database = /^\s*(passwd|group)\s*:(.*)$/.exec(line.replace(/#.*/, ''));
    // A bracketed action, such as [NOTFOUND=return], names no service.
    const services = database?.[2].replace(/\[[^\]]*\]/g, ' ').split(/\s+/).filter(Boolean) ?? [];
    if (services.some((service) => !LISTED_NAME_SERVICES.has(service))) return true;
  }
  return false;
}

/* `namesServiceGetentMayNotList` of /etc/nsswitch.conf. Without the file,
 * glibc reads the local files, and musl, which has no name services, reads
 * only those. True when the file can't be read, as the cautious answer. */
async function namesAccountsGetentMayNotList(): Promise<boolean> {
  try {
    return namesServiceGetentMayNotList(await fs.promises.readFile(NSSWITCH_CONF, 'utf8'));
  } catch (err) {
    return errorCode(err) !== 'ENOENT';
  }
}

/* `namesAccountsGetentMayNotList`, for a reader that must answer at once. */
function namesAccountsGetentMayNotListSync(): boolean {
  try {
    return namesServiceGetentMayNotList(fs.readFileSync(NSSWITCH_CONF, 'utf8'));
  } catch (err) {
    return errorCode(err) !== 'ENOENT';
  }
}

/* The standard output of a tool, by its full path, or null when it fails to
 * run or exits with an error. */
function toolOutput(tool: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(tool, [...args], ACCOUNT_READ_LIMITS, (err, stdout) => resolve(err ? null : String(stdout ?? '')));
  });
}

/* `toolOutput`, blocking until the tool exits. */
function toolOutputSync(tool: string, args: readonly string[]): string | null {
  try {
    return String(execFileSync(tool, [...args], { ...ACCOUNT_READ_LIMITS, encoding: 'utf8' }) ?? '');
  } catch {
    return null;
  }
}

/* `getent`, which reads the groups and accounts through the system's name
 * services, by the first of its full paths that answers. */
const GETENT_PATHS = ['/usr/bin/getent', '/bin/getent'];

async function getent(database: 'group' | 'passwd'): Promise<string | null> {
  for (const tool of GETENT_PATHS) {
    const output = await toolOutput(tool, [database]);
    if (output !== null) return output;
  }
  return null;
}

function getentSync(database: 'group' | 'passwd'): string | null {
  for (const tool of GETENT_PATHS) {
    const output = toolOutputSync(tool, [database]);
    if (output !== null) return output;
  }
  return null;
}

/* What `dscl` reads on macOS, by the arguments it runs with: each
 * `dscl . -list <path> <key>`, then the search path. */
const DSCL_LISTS = [['/Groups', 'PrimaryGroupID'], ['/Groups', 'GroupMembership'], ['/Groups', 'NestedGroups'], ['/Users', 'PrimaryGroupID'], ['/Users', 'UniqueID']] as const;
const DSCL_SEARCH_PATH = ['/Search', '-read', '/', 'SearchPath'] as const;

/* `dscl . -list <path> <key>`'s lines: a record's name, then the key's
 * values, split on blanks. */
function dsclLines(output: string): string[][] {
  return output.split('\n').map((line) => line.trim().split(/\s+/)).filter((fields) => fields[0] !== '');
}

/* What the account directory is read from: on macOS, `dscl`'s answers, in
 * the order of `DSCL_LISTS` and then the search path; elsewhere, `getent
 * group` and `getent passwd`, and whether /etc/nsswitch.conf names a service
 * `getent` may not list whole. A null answer is one that could not be read. */
type AccountListings =
  | { kind: 'dscl'; lists: (string | null)[]; searchPath: string | null }
  | { kind: 'getent'; unlisted: boolean; groups: string | null; accounts: string | null };

/* The account directory `listings` describe for `user` on `platform`, or null
 * where they can't be read, on a Mac that searches another directory, whose
 * accounts the local one doesn't list, or on a Linux host that reads them
 * from a service `getent` may not list whole. */
function accountDirectoryOf(platform: NodeJS.Platform, user: string, listings: AccountListings): AccountDirectory | null {
  const listed = new Map<number, Set<string> | null>();
  const nameToGid = new Map<string, number>();
  const nameToUid = new Map<string, number>();
  const primary: [string, number][] = [];
  const rootNames = new Set(['root']);
  if (listings.kind === 'dscl') {
    const [gids, memberships, nested, users, uids] = listings.lists.map((output) => (output === null ? null : dsclLines(output)));
    if (gids === null || memberships === null || nested === null || users === null || uids === null || listings.searchPath === null) return null;
    if (searchesAnotherDirectory(listings.searchPath)) return null;
    for (const [name, gid] of gids) {
      const id = Number(gid);
      if (!Number.isInteger(id)) continue;
      nameToGid.set(name, id);
      listed.set(id, new Set());
    }
    for (const [name, ...members] of memberships) {
      const id = nameToGid.get(name);
      if (id !== undefined) listed.set(id, new Set([...(listed.get(id) ?? []), ...members]));
    }
    for (const name of [...nested.map(([group]) => group), ...COMPUTED_GROUPS_ON_MACOS]) {
      const id = nameToGid.get(name);
      if (id !== undefined) listed.set(id, null);
    }
    for (const [name, gid] of users) primary.push([name, Number(gid)]);
    for (const [name, uid] of uids) {
      const id = Number(uid);
      if (!Number.isInteger(id)) continue;
      nameToUid.set(name, id);
      if (id === 0) rootNames.add(name);
    }
  } else {
    if (listings.unlisted || listings.groups === null || listings.accounts === null) return null;
    for (const line of listings.groups.split('\n')) {
      const [name, , gid, members] = line.split(':');
      const id = Number(gid);
      if (!name || gid === undefined || !Number.isInteger(id)) continue;
      nameToGid.set(name, id);
      listed.set(id, new Set([...(listed.get(id) ?? []), ...(members ?? '').split(',').filter(Boolean)]));
    }
    for (const line of listings.accounts.split('\n')) {
      const [name, , uid, gid] = line.split(':');
      if (!name || gid === undefined) continue;
      primary.push([name, Number(gid)]);
      const id = Number(uid);
      if (uid !== '' && Number.isInteger(id)) nameToUid.set(name, id);
      if (uid === '0') rootNames.add(name);
    }
  }
  const members = new Map<number, Set<string> | null>(listed);
  for (const [name, gid] of primary) {
    const known = members.get(gid);
    if (known !== null && known !== undefined) known.add(name);
  }
  const administrators = new Set(rootNames);
  for (const group of ADMINISTRATOR_GROUPS[platform] ?? []) {
    const id = nameToGid.get(group);
    for (const name of id === undefined ? [] : members.get(id) ?? []) administrators.add(name);
  }
  const administratorUids = new Set([0]);
  for (const name of administrators) {
    const uid = nameToUid.get(name);
    if (uid !== undefined) administratorUids.add(uid);
  }
  return { user, members, administrators, administratorUids };
}

/* The name of the account this process runs as, or null where it has no
 * entry in the account database, as in some containers and sandboxes, where
 * os.userInfo throws. */
function userName(): string | null {
  try {
    return os.userInfo().username;
  } catch {
    return null;
  }
}

/* The groups and the accounts that are in them, read once per judgment: on
 * Linux from `getent group` and `getent passwd`, on macOS from the local
 * directory by `dscl`, where a group whose members the system computes
 * (`COMPUTED_GROUPS_ON_MACOS`) can't be listed. Null where they can't be
 * read (`accountDirectoryOf`), or where the user has no entry of its own
 * (`userName`), so every group-writable entry then counts as exposed, and
 * only uid 0 counts like root. */
async function readAccountDirectory(platform: NodeJS.Platform): Promise<AccountDirectory | null> {
  const user = userName();
  if (user === null) return null;
  if (platform === 'darwin') {
    const [searchPath, ...lists] = await Promise.all([toolOutput('/usr/bin/dscl', DSCL_SEARCH_PATH), ...DSCL_LISTS.map(([recordPath, key]) => toolOutput('/usr/bin/dscl', ['.', '-list', recordPath, key]))]);
    return accountDirectoryOf(platform, user, { kind: 'dscl', lists, searchPath });
  }
  if (await namesAccountsGetentMayNotList()) return null;
  const [groups, accounts] = await Promise.all([getent('group'), getent('passwd')]);
  return accountDirectoryOf(platform, user, { kind: 'getent', unlisted: false, groups, accounts });
}

/* `readAccountDirectory`, blocking until the tools exit, for a reader that
 * must answer at once (`readOwnFileSync`). */
function readAccountDirectorySync(platform: NodeJS.Platform): AccountDirectory | null {
  const user = userName();
  if (user === null) return null;
  if (platform === 'darwin') {
    const lists = DSCL_LISTS.map(([recordPath, key]) => toolOutputSync('/usr/bin/dscl', ['.', '-list', recordPath, key]));
    return accountDirectoryOf(platform, user, { kind: 'dscl', lists, searchPath: toolOutputSync('/usr/bin/dscl', DSCL_SEARCH_PATH) });
  }
  if (namesAccountsGetentMayNotListSync()) return null;
  return accountDirectoryOf(platform, user, { kind: 'getent', unlisted: false, groups: getentSync('group'), accounts: getentSync('passwd') });
}

/* The account directory for one pass or judgment, read at most once, and only
 * when an owner other than the user and root, or a group-writable entry, needs
 * it. */
type DirectoryOnce = () => Promise<AccountDirectory | null>;

function directoryOnce(platform: NodeJS.Platform): DirectoryOnce {
  let read: Promise<AccountDirectory | null> | null = null;
  return () => (read ??= readAccountDirectory(platform));
}

function directoryOnceSync(platform: NodeJS.Platform): () => AccountDirectory | null {
  let read: { directory: AccountDirectory | null } | null = null;
  return () => (read ??= { directory: readAccountDirectorySync(platform) }).directory;
}

/* Whether a group has a member other than the user and the accounts that can
 * already act as root (`AccountDirectory.administrators`). */
function otherMembers(directory: AccountDirectory | null, gid: number): 'none' | 'some' | 'unknown' {
  const members = directory?.members.get(gid);
  if (directory === null || members === undefined || members === null) return 'unknown';
  for (const name of members) {
    if (name !== directory.user && !directory.administrators.has(name)) return 'some';
  }
  return 'none';
}

/* Whether the account with uid `owner` counts like root: uid
 * 0, or an administrator in `directory`. Where the directory can't be read,
 * only uid 0 does. */
function countsLikeRoot(owner: bigint, directory: AccountDirectory | null): boolean {
  return owner === ROOT_UID || (directory?.administratorUids.has(Number(owner)) ?? false);
}

/* Whether `exposureBy` needs the account directory to judge `seen` for the
 * user `uid`: its owner is neither the user nor root, or only its group-write
 * bit can let another account write it. */
function needsDirectory(seen: fs.BigIntStats, uid: bigint): boolean {
  if (seen.uid !== uid && seen.uid !== ROOT_UID) return true;
  const mode = Number(seen.mode);
  return !seen.isSymbolicLink() && (mode & 0o002) === 0 && (mode & 0o020) !== 0;
}

/* Why another account can write the entry `seen` (the proven-exposure test),
 * or null: another account, neither the user `uid` nor one that counts like
 * root, owns it; it has the other-write bit; or it has the group-write bit
 * and its group has a member other than the user and the administrators, or
 * members that can't be read. A link's own mode means nothing. `directory`
 * must be read when `needsDirectory` says so. */
function exposureBy(seen: fs.BigIntStats, uid: bigint, directory: AccountDirectory | null): ExposureReason | null {
  if (seen.uid !== uid && !countsLikeRoot(seen.uid, directory)) return 'another-owner';
  if (seen.isSymbolicLink()) return null;
  const mode = Number(seen.mode);
  if ((mode & 0o002) !== 0) return 'other-write';
  if ((mode & 0o020) === 0) return null;
  const others = otherMembers(directory, Number(seen.gid));
  if (others === 'none') return null;
  return others === 'some' ? 'group-write' : 'group-unknown';
}

/* `exposureBy`, reading the account directory through `directory`, at most
 * once, only when `needsDirectory` says the entry `seen` needs it. */
async function exposureWith(seen: fs.BigIntStats, uid: bigint, directory: DirectoryOnce): Promise<ExposureReason | null> {
  return exposureBy(seen, uid, needsDirectory(seen, uid) ? await directory() : null);
}

/* One `provenExposure` judgment: the user, where it starts, the device it
 * stays on, the mount points it never enters, the accounts it reads once,
 * when an owner or a group-writable entry first needs them, and the first
 * entry it could not read. `linksCount` is false where a link counts for
 * nothing, whoever owns it, as in the scratchpad's folders
 * (`removeOpenScratchpadFolders`), and true where another account's link is
 * exposure, as in the home's `uv`, from which the sidecar runs what it leads
 * to. */
interface ExposureJudgment {
  uid: bigint;
  rootsEntries: NonNullable<ExposureOptions['rootsEntries']>;
  linksCount: boolean;
  /* Where the walk passes over uv's own lock files (`isUvLockFile`). */
  uvLocks: UvLockFolders;
  /* The entry the judgment walks, by its real path, outside which a folder a
   * link of root's leads to is judged on its own (`judgeFolderOutside`). */
  walked: WalkedFolder;
  dev: bigint;
  mountPoints: ReadonlySet<string>;
  hardLinksProtected: boolean;
  directory: DirectoryOnce;
  notProven: string | null;
}

/* Why another account can write what the link with one name at `entry`,
 * named `named`, which root or an administrator owns, leads to, under
 * `root-made` (`ExposureOptions.rootsEntries`), by its resolution
 * (`resolveRootsLink`) and what another account can write through it
 * (`judgeRootsLink`): `another-owner` when it is refused; the proven-exposure
 * test of the entry it is passed over at, root's or an administrator's entry
 * its group or others can write or one that is neither a regular file nor a
 * folder, as a pipe (`exposureWith`); and, for a folder outside the judged
 * entry that it leads to, kept or passed over for a write bit no other account
 * can use, the first exposure below it. Nothing otherwise. When it is passed
 * over at an entry the resolution did not reach or the user can't read, or
 * such a folder holds one it could not read, it is not proven: the judgment
 * notes it (`ExposureJudgment.notProven`), and the caller warns and keeps the
 * folder, since nothing shows whether another account can write what it could
 * not reach or read. */
async function exposureOfRootsLink(entry: string, named: string, judgment: ExposureJudgment): Promise<ExposureReason | null> {
  const taken = await resolveRootsLink(entry, path.dirname(named), judgment.uid, judgment.directory, judgment.walked.othersFuse);
  const judged = await judgeRootsLink(taken, judgment.walked, judgment.uid, judgment.directory);
  if (judged.kind === 'unchecked') throw new PrivateFolderError('external-link-unchecked', named);
  if (judged.kind === 'exposed') return judged.reason;
  if (judged.kind === 'unread') judgment.notProven ??= named;
  return null;
}

/* Why another account can write the entry at `entry`, named `named`, which
 * lstat read as `seen`, or null (`exposureBy`). An entry root or an
 * administrator owns counts as theirs, not another account's, as
 * `judgment.rootsEntries` says (`ExposureOptions`): every one under
 * `every-entry`; under `root-made`, root's file or folder that `rootMade`
 * takes as made by root, and root's or an administrator's link with one name
 * by its resolution (`exposureOfRootsLink`), while any other entry of an
 * administrator's counts as another account's, as root's files keep the uid-0
 * rule. A link's own mode means nothing. */
async function exposureOf(entry: string, named: string, seen: fs.BigIntStats, judgment: ExposureJudgment): Promise<ExposureReason | null> {
  if (seen.uid !== judgment.uid && judgment.rootsEntries === 'root-made') {
    const oneNameLink = seen.isSymbolicLink() && seen.nlink === 1n;
    if (seen.uid === ROOT_UID ? rootMade(seen, judgment.hardLinksProtected) === 'not-root-made' : !(oneNameLink && countsLikeRoot(seen.uid, await judgment.directory()))) return 'another-owner';
    if (oneNameLink) return exposureOfRootsLink(entry, named, judgment);
  }
  return exposureWith(seen, judgment.uid, judgment.directory);
}

/* The first entry at or below `entry`, which lstat read as `seen`, that
 * another account can write, by its name under `named`, or null. It never
 * follows a link, and passes every link over where links count for nothing
 * (`ExposureJudgment.linksCount`), and uv's own lock files where
 * `judgment.uvLocks` says uv keeps them (`isUvLockFile`). It stays on the
 * device it started on and never enters a mount point; a mount top it finds
 * there is exposure when the mount table, read again, names it as a FUSE
 * mount another account made (`isOthersFuseTopNow`), as one made since the
 * caller read the table. It reaches each child
 * through its open folder (`openDirectoryPath`). An entry the kernel keeps
 * it out of (`DENIED_CODES`), as macOS's privacy protection does with EPERM,
 * is noted in `judgment.notProven`, and the walk goes on. */
async function exposedBelow(entry: string, named: string, seen: fs.BigIntStats, judgment: ExposureJudgment): Promise<Extract<ProvenExposure, { kind: 'exposed' }> | null> {
  if (!judgment.linksCount && seen.isSymbolicLink()) return null;
  if (isUvLockFile(named, seen, judgment.uid, judgment.uvLocks)) return null;
  const mountTop = seen.dev !== judgment.dev || judgment.mountPoints.has(named);
  // A mount made since the table was read, which sits on another device as any mount does.
  if (mountTop && (await isOthersFuseTopNow(named, judgment.walked.platform, judgment.directory))) return { kind: 'exposed', entry: named, reason: 'another-owner' };
  const reason = await exposureOf(entry, named, seen, judgment);
  if (reason !== null) return { kind: 'exposed', entry: named, reason };
  if (!seen.isDirectory() || mountTop) return null;
  const unread = () => {
    judgment.notProven ??= named;
    return null;
  };
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(entry, openNoFollowFlags(fs.constants.O_DIRECTORY));
  } catch (err) {
    const code = errorCode(err);
    if (code === 'ELOOP' || code === 'ENOTDIR' || code === 'ENOENT') return null;
    if (DENIED_CODES.has(code ?? '')) return unread();
    throw err;
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.dev !== seen.dev || opened.ino !== seen.ino) throw new ChangedWhileChecked(named);
    const anchor = openDirectoryPath(handle.fd, named);
    let names: string[];
    try {
      names = await fs.promises.readdir(anchor);
    } catch (err) {
      if (DENIED_CODES.has(errorCode(err) ?? '')) return unread();
      throw err;
    }
    for (const name of names) {
      throwIfPastPathMax(anchor, name);
      const child = path.join(anchor, name);
      let childSeen: fs.BigIntStats;
      try {
        childSeen = await fs.promises.lstat(child, { bigint: true });
      } catch (err) {
        if (errorCode(err) === 'ENOENT') continue;
        if (DENIED_CODES.has(errorCode(err) ?? '')) {
          judgment.notProven ??= path.join(named, name);
          continue;
        }
        throw err;
      }
      const found = await exposedBelow(child, path.join(named, name), childSeen, judgment);
      if (found !== null) return found;
    }
    return null;
  } finally {
    await handle.close();
  }
}

/**
 * Whether another account can write `entry`, or anything below it, as an
 * interpreter, a tool environment or anything else the user runs: proven
 * exposure. An entry is exposed when another account owns it; when it has the
 * other-write bit; or when it has the group-write bit and its group has a
 * member other than the user, counting the group's listed members and every
 * account whose primary group it is, where the administrators (macOS's
 * `admin`; Linux's `sudo`, `wheel` and `admin`) count like root and are not
 * others, and a group whose members can't be listed, as one macOS computes,
 * counts as exposed. So a group-writable entry in a group only
 * the user is in, as Ubuntu's user-private group under a umask of 002 makes
 * one, is not exposed. A link's own mode means nothing, and it is never
 * entered; under `rootsEntries: 'root-made'`, root's link is read by stat, to
 * judge what it leads to. The walk stays on the device `entry` is on and
 * never enters a mount point (`ExposureOptions.mountPoints`). With
 * `uvLocks`, it passes over the lock files uv keeps there, which uv makes
 * with mode 0666 and never reads (`isUvLockFile`). An entry it can't read,
 * as the kernel denies it with EACCES or EPERM, is not proven either way
 * (`not-proven`), and an exposure found on a filesystem that keeps no modes
 * or records no owner, which a probe file shows, is `modes-not-kept`. It
 * changes no mode. Rejects on any other error, such as EIO, or an entry
 * swapped while it is read (`ChangedWhileChecked`).
 *
 * Root's entry, and an administrator's, counts as theirs, not another
 * account's, as `ExposureOptions.rootsEntries` says: every one by default,
 * and only what root made in a folder of the user's under `root-made`, as the
 * home pass asks of the home's `uv`, with a link of root's or an
 * administrator's taken by its resolution, and one that leads to a folder
 * outside `named` by everything below that folder (`judgeFolderOutside`).
 * One whose resolution reaches nothing it can judge is not proven
 * (`exposureOfRootsLink`).
 */
export async function provenExposure(entry: string, { platform = process.platform, named = entry, mountPoints = new Set(), othersFuse = NO_FUSE_MOUNTS, rootsEntries = 'every-entry', uvLocks = {} }: ExposureOptions = {}): Promise<ProvenExposure> {
  let seen: fs.BigIntStats;
  try {
    seen = await fs.promises.lstat(entry, { bigint: true });
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'absent' };
    if (DENIED_CODES.has(errorCode(err) ?? '')) return { kind: 'not-proven', entry: named };
    throw err;
  }
  const judgment: ExposureJudgment = {
    uid: BigInt(currentUid()),
    rootsEntries,
    linksCount: true,
    uvLocks,
    walked: { external: externalBudget(), root: named, unwalked: ENTERS_EVERY_NAME, othersFuse, platform },
    dev: seen.dev,
    mountPoints,
    hardLinksProtected: await hardLinksAreProtected(),
    directory: directoryOnce(platform),
    notProven: null,
  };
  const exposed = await exposedBelow(entry, named, seen, judgment);
  if (exposed === null) return judgment.notProven === null ? { kind: 'not-exposed' } : { kind: 'not-proven', entry: judgment.notProven };
  const probe = await newFileProbe(seen.isDirectory() ? entry : path.dirname(entry));
  if (probe !== null && (probe.uid !== currentUid() || (probe.mode & GROUP_AND_OTHER) !== 0)) return { kind: 'modes-not-kept' };
  return exposed;
}

const HOME_PASS: OncePass = {
  marker: PRIVATE_MODES_MARKER,
  role: 'store-root',
  home: true,
  takesRootsEntries: true,
  uncheckedEntries: { kind: 'name-and-refuse' },
  skippedEvent: 'private_files_left_some_entries_in_a_home_as_they_are',
  incompleteEvent: 'private_files_could_not_tighten_every_entry_in_a_home',
};

/* The scratchpad's saved sessions and environments in `~/.anton`, which anton
 * makes again when they are missing (`SCRATCHPAD_FOLDERS` in anton's
 * anton/workspace.py). */
const SCRATCHPAD_FOLDERS = ['scratchpad-sessions', 'scratchpad-venvs'] as const;

/* Removes every folder of `SCRATCHPAD_FOLDERS` in the legacy `~/.anton`, open
 * at `anchor`, when one of them, or an entry below it, is one another account
 * can write (the proven-exposure test, `exposedBelow`, with the pass's account
 * directory), before the legacy cut walks the folder and writes the marker
 * anton's own check of `~/.anton` takes as done. That check makes the same
 * removal before its own walk, but only when no marker counts: it returns at
 * one that does before it removes anything (`check_private_tree_once` and
 * `_remove_folders_others_could_write` in anton's anton/utils/private_dir.py).
 * It then trusts the marker this pass writes, so this pass removes them before
 * it writes that marker, or such a folder would stay for good: the next
 * scratchpad loads a saved session, and runs an environment's code, as the
 * user, and anton makes both folders again when it needs them. A
 * group-writable entry whose group only the user and the administrators are
 * in, as Ubuntu's user-private group under a umask of 002 makes one, is no
 * exposure, so saved sessions stay there. Each name is read by lstat through
 * the open root: a link, or a folder on another device, is left to the walk,
 * never followed or entered, and so is a mount point below. A link below
 * counts for nothing, whoever owns it, as in anton's and cowork-server's
 * removal: the walk then leaves another account's link unchecked, writes no
 * marker, and anton's own walk refuses it by name. An
 * entry it can't read is not proven either way: when nothing else is exposed,
 * the folders stay, with a warning that names it. Where the filesystem keeps
 * no modes, they say nothing about other accounts, and nothing is removed.
 * The removal changes no mode. Resolves to the name of a folder it could not
 * remove, such as one holding an entry another account owns, after a warning
 * that names it; the pass then records no marker, and anton's check refuses
 * the folder by name. Any other error rejects, as a folder swapped while it
 * reads it does (`ChangedWhileChecked`). Before macOS 27, so does a name the
 * kernel would cut short in its `/.vol` path, here or in the check below it
 * (`throwIfPastPathMax`): it fails with ENAMETOOLONG, and the pass reports
 * itself incomplete. Node's recursive removal joins each name below the
 * folder onto that path itself, with no such check: there an entry whose real
 * path is exactly 1,024 bytes is reached one byte short, always at or inside
 * the folder it removes, and the removal then fails, naming that folder. */
async function removeOpenScratchpadFolders(handle: fs.promises.FileHandle, root: string, anchor: string, run: PassRun): Promise<string | null> {
  const present: string[] = [];
  const judgment: ExposureJudgment = {
    uid: run.uid,
    rootsEntries: 'every-entry',
    linksCount: false,
    uvLocks: {},
    walked: { external: run.external, root, unwalked: ENTERS_EVERY_NAME, othersFuse: run.othersFuse, platform: run.platform },
    dev: run.dev,
    mountPoints: run.mountPoints,
    hardLinksProtected: run.hardLinksProtected,
    directory: run.directory,
    notProven: null,
  };
  let exposed = false;
  for (const name of SCRATCHPAD_FOLDERS) {
    throwIfPastPathMax(anchor, name);
    const folder = path.join(anchor, name);
    const seen = await lstatIfPresent(folder);
    const logical = path.join(root, name);
    if (seen === undefined || !seen.isDirectory() || seen.dev !== run.dev || run.mountPoints.has(logical)) continue;
    present.push(name);
    exposed ||= (await exposedBelow(folder, logical, seen, judgment)) !== null;
  }
  if (!exposed) {
    if (judgment.notProven !== null) {
      diagnostic(LOGGER, 'WARNING', 'private_files_kept_a_scratchpad_folder_it_could_not_read_all_of', '[private-files] kept anton’s scratchpad folders in the legacy ~/.anton, though it could not read all of them to tell whether another account could write them', { entry: path.relative(root, judgment.notProven) });
    }
    return null;
  }
  if (!(await filesKeepModes(anchor))) return null;
  for (const name of present) {
    try {
      await removeOnHomeMount(handle, root, name, run.dev, await directoryMountId(handle.fd));
    } catch (err) {
      diagnostic(LOGGER, 'WARNING', 'private_files_could_not_remove_a_scratchpad_folder_others_could_write', '[private-files] could not remove anton’s scratchpad folder in the legacy ~/.anton, which other accounts could write; remove it, then start Cowork again', { entry: name }, err);
      return name;
    }
  }
  diagnostic(LOGGER, 'WARNING', 'private_files_removed_scratchpad_folders_others_could_write', '[private-files] removed anton’s scratchpad sessions and environments from the legacy ~/.anton, which other accounts could write; the scratchpad makes them again', { count: present.length });
  return null;
}

async function lstatIfPresent(entry: string): Promise<fs.BigIntStats | undefined> {
  try {
    return await fs.promises.lstat(entry, { bigint: true });
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return undefined;
    throw err;
  }
}

/* anton walks `~/.anton` behind the same marker, and refuses an entry another
 * account owns or one it can't read. So a marker here must mean that no such
 * entry was found, or anton would never look. The same holds for an entry
 * root owns, which this pass leaves to anton's walk, unchecked: that walk
 * judges root's link by what it leads to, gives root's readable file in the
 * user's folder the user's own copy, and writes no marker while it passes
 * over one of root's entries, such as one the user can't read, root's file
 * its group or others can write, or root's link that leads nowhere it takes,
 * so that it names it again at each start. Until the user owns such an
 * entry, this pass then walks again at every launch too. Before its walk,
 * the pass removes the scratchpad's folders when other accounts could write
 * them (`removeOpenScratchpadFolders`), as anton's check does. */
const LEGACY_ANTON_CUT: OncePass = {
  marker: HARD_LINKS_CUT_MARKER,
  role: 'legacy-anton',
  home: false,
  takesRootsEntries: false,
  uncheckedEntries: { kind: 'unmarked', event: 'private_files_left_entries_it_could_not_check_in_the_legacy_home' },
  skippedEvent: 'private_files_left_some_hard_linked_files_as_they_are',
  incompleteEvent: 'private_files_could_not_cut_every_hard_link_in_a_folder',
};

const PRIVATE_TREE_CHECK: OncePass = {
  marker: HARD_LINKS_CUT_MARKER,
  role: 'private-tree',
  home: false,
  takesRootsEntries: false,
  uncheckedEntries: { kind: 'refuse' },
  skippedEvent: 'private_files_left_some_entries_below_a_private_folder_as_they_are',
  incompleteEvent: 'private_files_could_not_check_every_entry_below_a_private_folder',
};

/**
 * Strip the group and other bits from every entry under `home`, once.
 *
 * Files end 0600, executables and folders 0700, and the owner's own bits never
 * change. The pass reads each entry with lstat and never follows a link, so a
 * link's target outside the home keeps its mode. It stays on the home's
 * device. It never changes a mode that a name outside the home can see: a
 * hard-linked file is one inode, so the name in the home that needs tightening
 * gets its own inode instead, a copy of the same bytes renamed over it, and
 * the other names keep the file and its mode; one only the user can have
 * linked is left as it is (`isOwnHardLink`), and so is a FIFO, a socket or a
 * device with a second name, or a file with one whose owner can't read it,
 * which have no bytes to copy. `coding/` is pinned to 0700, and
 * below it the pass cuts only hard-linked files and changes no other mode.
 *
 * An entry another account owns, a link of that account's included, is left
 * where it is, never entered or changed, and the pass returns the home as
 * `refused` with `another-owner-in-home`, naming each such entry up to
 * `NAMED_ENTRIES_CAP`, with their count, and records no marker. It also
 * records those entries itself as soon as the store roots are done
 * (`recordForeignEntries`), so the sidecar's start refuses the home, with that
 * message, when the store roots are done before it stops waiting for the pass
 * and for the verdict on `uv` (`startServerUnlocked` in server-process.ts). A
 * pin of the home, and so sign-in and a settings write, still succeed.
 * One root made is left where it is, and walked as the user's. One the user
 * can't read, by the bits or the kernel, a folder of root's the user can't
 * both list and search, and root's file its group can write whose group only
 * the user and the administrators are in, are left as they are and named in a
 * warning that gives targeted recovery advice. The sidecar
 * reads the home's entries by their path, so root's file another account can
 * write (the proven-exposure test, `exposureWith`), as a 0666 one, counts as
 * another account's, and so does root's file or link that has a second name,
 * which another account can make on macOS (`rootMade`, `rootMadeAt`). A link
 * with one name that root or an administrator owns counts by its resolution
 * (`resolveRootsLink`): kept when every folder on the way passes the
 * proven-exposure test and it leads to the user's own entry, or to root's or
 * an administrator's file or folder that the user can read and that neither
 * its group nor others can write; refused, as another account's entry, when a
 * folder on the way is one another account can write, or when what it leads to
 * is another account's or one another account can write, as /tmp; and passed
 * over, with that warning, otherwise, as a link to nothing behind a folder
 * that passed. A kept link to a folder outside the home, which the walk never
 * follows, counts by everything below that folder, as anton takes one
 * (`judgeFolderOutside`): another account's entry there, or one another
 * account can write, refuses the home, and one the pass can't read passes the
 * link over. One on another device, or at a mount top on the home's own
 * device, which only the user or an administrator can make, is left as it is,
 * except the top of a FUSE mount another account made
 * (`isFuseMountOfAnotherAccount`), whose daemon answers each lookup there as
 * it likes: the pass names it from the mount table, without looking at it,
 * wherever it sits in the home, `.claude-mindshub/tasks` included, apart from
 * `uv`, which the verdict on `uv` judges, and below a name the pass never
 * enters (`nameOthersFuseInHome`); one the pass finds on another device that
 * the table did not name when the pass read it, as one made since, counts by
 * the table read again (`isOthersFuseTopNow`). A home at or below the top of
 * such a mount is refused as that account's folder before any lookup there,
 * the removal of a moved `uv` included, whatever owner, marker or error its
 * daemon gives, and so is every pin of it, from boot's first on, by the same
 * reading of the table (`refuseHomeOnOthersFuse`, `refusalOfHome`). Where
 * that table can't be read, the pass looks nothing up in the home, that
 * removal included, and ends as one that could not finish, so it runs again
 * at the next launch, as it ends where its own later read of the table
 * fails. The home's
 * `.moved-aside`, where an earlier build moved such entries, is never entered
 * (`MOVED_ASIDE_DIR`). The home's `uv` is judged before anything in it
 * changes, and removed on proven exposure, so the installer builds it again;
 * an entry another account owns there refuses nothing, since it is such an
 * exposure (`judgeToolEnvironment`). The OTA UI cache in the home is removed
 * too (`discardUiCache`), on the pass that first runs over each home.
 *
 * The pass visits every entry outside the checkouts folders (`coding/` under
 * each store root) and `uv` first, then judges and removes or walks `uv`, then
 * removes the UI cache. It never enters a checkout container.
 *
 * The pass does not touch `home` itself: `pinPrivateDir` owns that.
 *
 * Asynchronous because it is slow: 3 to 6 s for 20,000 entries on macOS. The
 * pin keeps other accounts from adding anything once the boot step resolves,
 * and the sidecar's start waits for this pass, for at most three minutes, on a
 * launch that finds no marker (`makeHomesPrivateAtBoot`). It never rejects: a
 * failure is logged and returned.
 */
export async function tightenHomeOnce(home: string, { platform = process.platform }: PlatformOption = {}): Promise<OncePassResult> {
  if (platform === 'win32') return { kind: 'skipped', reason: 'windows' };
  // Before any lookup of the home, the removal's included, which that daemon may never answer.
  let othersFuseTop: OthersFuseFound | null;
  try {
    othersFuseTop = othersFuseFound(home, platform);
  } catch (err) {
    if (!(err instanceof MountTableUnread)) throw err;
    // As the pass's own read of the table ends it (`runOncePass`), here with no lookup of the home.
    diagnostic(LOGGER, 'WARNING', HOME_PASS.incompleteEvent, '[private-files] could not finish a one-time pass; it runs again next launch', { count: 1 }, err);
    return { kind: 'incomplete', changed: 0, failures: 1, failure: { kind: 'entry', entry: home, code: errorCode(err.cause) ?? null } };
  }
  if (othersFuseTop !== null) return refuseHomeOnOthersFuse(othersFuseTop);
  await removeDiscardedToolEnvironments(home);
  return runOncePass(home, HOME_PASS, { platform });
}

/**
 * Whether `home` holds the home pass's marker, so `tightenHomeOnce` would walk
 * nothing. Also true wherever the pass walks nothing for another reason: on
 * Windows, which has its own walk of a home outside the profile, for a home
 * that is not there, and for one another account owns, which the pin refuses.
 * True too when the home can't be read to look, since the pass could not walk
 * it either, and a pass that can't finish never holds the start. False for a
 * home at or below the top of a FUSE mount another account made, and where
 * the Linux mount table can't be read (`othersFuseRefusal`), found before
 * any lookup there, so whatever owner, marker or error that account's daemon
 * gives there, the start waits for the pass, which refuses the home
 * (`refuseHomeOnOthersFuse`), or ends incomplete with no lookup where it
 * can't read the table either, and the start's own verdict on `uv` refuses
 * the start (`toolEnvironmentRefusal`).
 */
export async function homePassIsDone(home: string, { platform = process.platform }: PlatformOption = {}): Promise<boolean> {
  if (platform === 'win32') return true;
  if (refusalOfHome(home, { platform }) !== null) return false;
  let handle: fs.promises.FileHandle;
  let real: string;
  try {
    real = await fs.promises.realpath(home);
    handle = await fs.promises.open(real, openNoFollowFlags(fs.constants.O_DIRECTORY));
  } catch {
    return true;
  }
  try {
    const uid = BigInt(currentUid());
    if ((await handle.stat({ bigint: true })).uid !== uid) return false;
    return await hasMarker(openDirectoryPath(handle.fd, real), HOME_PASS.marker, { uid, checkModes: true });
  } finally {
    await handle.close();
  }
}

/* The Linux mount table's FUSE mounts that neither the user nor root made
 * (`fuseMountCandidates`), with every line the table gives each mount point,
 * for a check that must answer at once. A mount point counts as another
 * account's only once `isOthersFuseSync` says so of one of its lines, which
 * reads the account directory, through `directory`, at most once, and only
 * for a mount point the check meets; the start gate keeps only another
 * account's mount points before it builds one (`othersFuseStartRefusal`).
 * `placed` gives the tops a walk compares
 * its folders with (`placedTops`), placed at its first call and kept. `seen`
 * keeps, by its path as the table spells it, what the check's look at each
 * folder that holds such a top found (`HolderLook`, `sameEntry`). `walked`
 * keeps, by its path as the walk spells it, the device and inode of each
 * entry on a walk's way that the check compared with such a folder. The
 * start gate builds one for its whole start (`othersFuseStartRefusal`), and
 * each check after it builds its own (`fuseMountsSync`), so what a look
 * found lasts no longer than that start or that check. */
interface FuseMountsSync {
  candidates: ReadonlyMap<string, readonly MountInfoLine[]>;
  directory: () => AccountDirectory | null;
  placed: () => readonly PlacedTop[];
  seen: Map<string, HolderLook>;
  walked: Map<string, string>;
}

/* What a look at a folder that holds the top of a FUSE mount another account
 * made found (`sameEntry`): its device and inode, as `${dev}:${ino}`; null
 * where the look ended as a lookup of the user's ends there
 * (`GATE_WALK_ENDS`); or the error it failed with otherwise, as EIO, kept so
 * that each later compare that needs that look meets the same failure with
 * no second look. */
type HolderLook = string | null | { failure: unknown };

/* What a walk needs of `FuseMountsSync` to tell which tops a folder holds
 * (`holds`), which the root links' look (`OthersFuse.reachedAt`) keeps
 * too. */
type GateTops = Pick<FuseMountsSync, 'placed' | 'seen' | 'walked'>;

/* No error ends `resolveBesideOthersFuse`'s walk: each one throws. */
const NO_WALK_ENDS: ReadonlySet<string> = new Set();

/* The errors that end the start gate's walk of a path where it stands, as an
 * end every lookup of the user's meets there too, Cowork's own included:
 * nothing at the name (ENOENT, ENOTDIR), a folder on the way the user may
 * not search (EACCES, EPERM), or a FUSE mount there whose program is gone
 * (ENOTCONN). The table lists that mount as no other account's, since the
 * gate judges another account's FUSE mount by the table before it reads
 * its name, or lists it nowhere, as one made after the table was read. The
 * rest of the path is then judged by its names (`othersFuseStartRefusal`).
 * Any other error is no such end, and refuses: one the next lookup may not
 * meet, as EIO, or ESTALE on a network share, and more links on the way
 * than the kernel follows in one path (ELOOP, `LINKS_FOLLOWED_MAX`). The
 * kernel's own lookup ends there, but Node's `fs.realpathSync`, which
 * Cowork runs on a home and on a folder it judges, resolves one name at a
 * time with no such limit, so it follows a path whose links are spread over
 * its names past the 40th onto whatever mount they lead to, as Python's
 * `os.path.realpath` does in anton, whose gate takes the same ends. The same
 * errors at the look at a folder that holds such a top show that no walk of
 * the user's stands in that folder (`sameEntry`). anton's `_GATE_WALK_ENDS`
 * and cowork-server's hold the same errors. */
const GATE_WALK_ENDS: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ENOTCONN']);

/* A check after the start gate could not read the Linux mount table
 * (`fuseMountsSync`), so it can't tell whether another account's FUSE mount
 * sits at, above or inside what it guards. It fails closed, as the gate
 * does, which refuses the start where it can't read the table, and as
 * anton's and cowork-server's checks after their gates do: each check that
 * meets this refuses what it guards (`refusalOf`, `mount-table-unread`), and
 * a reader throws `OwnerUnread` with that refusal (`readerRefusalAt`).
 * Where the home pass's first read of the table fails, it ends with no
 * lookup of the home, and runs again at the next launch (`tightenHomeOnce`). */
class MountTableUnread extends Error {
  constructor(options: { cause: unknown }) {
    super('Could not read the mount table (/proc/self/mountinfo)', options);
    this.name = 'MountTableUnread';
  }

  /* The refusal of `entry`, the path a check was given. */
  refusalOf(entry: string): PrivateFolderError {
    return new PrivateFolderError('mount-table-unread', entry, { cause: this.cause });
  }
}

/* `FuseMountsSync` from the table read now, or null off Linux, where there
 * is no /proc (`linuxMountTableSync`), and while the table lists no FUSE
 * mount another account could have made. Throws `MountTableUnread` where the
 * table can't be read. */
function fuseMountsSync(platform: NodeJS.Platform): FuseMountsSync | null {
  if (platform !== 'linux') return null;
  let lines: MountInfoLine[];
  try {
    lines = linuxMountTableSync(platform);
  } catch (err) {
    throw new MountTableUnread({ cause: err });
  }
  const candidates = fuseMountCandidates(lines);
  return candidates.size === 0 ? null : fuseMountsOf(candidates, platform);
}

/* `FuseMountsSync` of `candidates`, the table's FUSE mounts that neither the
 * user nor root made (`fuseMountCandidates`), with nothing looked at yet, and
 * the account directory `directory` reads once. */
function fuseMountsOf(candidates: ReadonlyMap<string, readonly MountInfoLine[]>, platform: NodeJS.Platform, directory = directoryOnceSync(platform)): FuseMountsSync {
  let placed: readonly PlacedTop[] | undefined;
  const fuse: FuseMountsSync = {
    candidates,
    directory,
    placed: () => (placed ??= placedTops(candidates.keys(), (outer) => isOthersFuseSync(fuse, outer))),
    seen: new Map(),
    walked: new Map(),
  };
  return fuse;
}

/* Whether one of the table's lines at the real path `mountPoint` is a FUSE
 * mount another account made (`isFuseMountOfAnotherAccountSync`), by `fuse`. */
function isOthersFuseSync(fuse: FuseMountsSync, mountPoint: string): boolean {
  return (fuse.candidates.get(mountPoint) ?? []).some((mount) => isFuseMountOfAnotherAccountSync(mount, fuse.directory));
}

/* A top of a FUSE mount the table lists, which a walk compares its folders
 * with (`placedTops`): `top`, as the table names it, and `names`, the names
 * of its path, `/` first (`namesOf`). */
interface PlacedTop {
  top: string;
  names: readonly string[];
}

/* The names of the absolute path `entry`, `/` first, as Python's
 * `Path.parts` gives them. */
function namesOf(entry: string): string[] {
  return [path.sep, ...entry.split(path.sep).filter((name) => name !== '')];
}

/* Of the mount tops `tops`, in order, each with the names of its path, those
 * a walk compares its folders with: each but `/`, which holds every path and
 * which the walk takes at once (`resolveBesideOthersFuse`), and but one
 * inside another top that is another account's (`isOthers`), whose lookups
 * go to that account's program, and which refuses what it holds first, so a
 * check never looks at a folder on another account's mount. `isOthers` is
 * asked only of a top that holds another one. cowork-server's
 * `_placed_tops` and anton's place tops the same way. */
function placedTops(tops: Iterable<string>, isOthers: (top: string) => boolean): PlacedTop[] {
  const all = [...tops].sort();
  const outers = all.filter((outer) => all.some((top) => isBelowFolder(top, outer)) && isOthers(outer));
  return all.filter((top) => top !== path.sep && !outers.some((outer) => isBelowFolder(top, outer))).map((top) => ({ top, names: namesOf(top) }));
}

/* Whether the path `entry` sits below the folder at the path `folder`. */
function isBelowFolder(entry: string, folder: string): boolean {
  return entry !== folder && (folder === path.sep || entry.startsWith(folder + path.sep));
}

/* The listings one walk or one check read, by the path of each folder it
 * listed, as the names that folder lists, or null where the listing failed
 * (`listed`). */
type Listings = Map<string, ReadonlySet<string> | null>;

/* The names the folder at the path `folder` lists, read as bytes, as the
 * table's text is (`mountTableText`), once per walk and kept in `listings`;
 * null where the listing fails. A listing reads the folder's own names and
 * asks nothing of a mount on one of them. */
function listed(folder: string, listings: Listings): ReadonlySet<string> | null {
  if (!listings.has(folder)) {
    let names: ReadonlySet<string> | null;
    try {
      names = new Set(fs.readdirSync(folder, { encoding: 'buffer' }).map(mountTableText));
    } catch {
      names = null;
    }
    listings.set(folder, names);
  }
  return listings.get(folder) ?? null;
}

/** Whether the names `one` and `other` are one name once folded
 *  (`foldedName`), as a disk that ignores case and Unicode's form may find
 *  one entry by either. A name that holds a byte in no valid UTF-8 sequence,
 *  which the table's and a listing's reader keep as a lone surrogate
 *  (`mountTableText`), is compared as it is, byte for byte. cowork-server's
 *  and anton's `_fold_to_one_name` compare names the same way. */
export function foldToOneName(one: string, other: string): boolean {
  if (/\p{Cs}/u.test(one) || /\p{Cs}/u.test(other)) return one === other;
  return foldedName(one) === foldedName(other);
}

/** `name` folded as the start gate folds a name: NFC, then lower case, then
 *  upper case, then lower case again, then NFC, with no locale. That joins
 *  each character with what NFC and Python's `str.casefold` give it, as the
 *  long `ſ` with `s` and the capital sharp `ẞ` with `ss`, and more, as the
 *  dotless `ı` with `i`. A longer name whose marks NFC puts in another order
 *  may fold apart from one `str.casefold` alone takes for it, as `α` with a
 *  ypogegrammeni (U+0345) and a grave accent beside `α` with an iota and a
 *  grave accent, which upper case takes as one name too. JavaScript and
 *  Python both have it built in, with no table: anton's and cowork-server's
 *  fold a name the same way, and tests/fixtures/name-fold.json, which Python
 *  wrote, holds what it gives for each code point. */
export function foldedName(name: string): string {
  return name.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');
}

/** The look at `holder`, a folder that holds another account's FUSE mount
 *  whose top is `top`, failed with an error that ends no lookup of the
 *  user's there, such as EIO, so a check can't tell whether its way passes
 *  through that folder (`sameEntry`). The start gate refuses then
 *  (`holder-unseen`), naming that folder. */
class HolderUnseen extends Error {
  constructor(readonly holder: string, readonly top: string, options: { cause: unknown }) {
    super(`could not look at ${holder}, which holds the FUSE mount at ${top}`, options);
    this.name = 'HolderUnseen';
  }
}

/* Of `candidates`, tops placed for a walk (`placedTops`), those that the
 * folder a walk stands in at the path `at` may hold by the paths and the
 * listings alone (`mayHold`), and that are another account's (`isOthers`),
 * in order. The account directory, which `isOthers` may read, is asked only
 * about a top the listings leave open, and a look at a folder off the walk's
 * way is made only for such a top (`firstHeld`), so an administrator's or
 * root's mount, which is no other account's, gets no look. The start gate,
 * as cowork-server's and anton's, places only other accounts' tops, since
 * it drops an administrator's before it walks. */
function othersAmong(at: string, candidates: readonly PlacedTop[], listings: Listings, isOthers: (top: string) => boolean): PlacedTop[] {
  const names = namesOf(at);
  return candidates.filter((placed) => mayHold(names, placed, listings) && isOthers(placed.top));
}

/* The path a start gate's walk is walking, `real`: the folders it resolved,
 * with the rest of its names joined on, and the table `fuse` it walks beside
 * (`firstHeld`). */
interface Walking {
  real: string;
  fuse: FuseMountsSync;
}

/* The first of `candidates` that the folder a walk stands in at the path
 * `at` holds (`holds`), taking one it holds with no look first; or, before
 * any of them needs a look, a top at, above or inside the path the walk is
 * walking (`walking`); null where it holds none. `candidates` are the tops
 * of FUSE mounts another account made that would change the verdict if that
 * folder held them, in the order a refusal names them (`othersAmong`), as
 * each caller tells from the paths, the listings and the table alone, so
 * the walk makes no look whose answer can't change the verdict. A candidate
 * whose path matches the walk's byte for byte down to `at` is held with no
 * look, and the first such one is taken. Otherwise, where any candidate is
 * left to ask and the start gate walks (`walking`), the first top of such a
 * mount that the table names at, above or inside `walking.real` by its own
 * path is taken, with no look (`topAtAboveOrInside`): the table's paths are
 * the kernel's own, every name of them a folder, so such a top sits at,
 * above or inside where the walk's path leads, and refuses the start
 * whatever a look would show. `walking` is null for a check after the gate,
 * which takes no such top, and where a `..` is among the rest of the walk's
 * names, since a link before it may lead elsewhere, which the joined names
 * don't show. Otherwise each candidate is asked in turn, and the first held
 * is taken. A look that fails (`HolderUnseen`) throws only where no
 * candidate is held, since a held one decides the verdict whatever that look
 * would have shown. cowork-server's `StartGate.first_held` takes a top the
 * same way. */
function firstHeld(at: string, candidates: readonly PlacedTop[], tops: GateTops, listings: Listings, walking: Walking | null): PlacedTop | null {
  const names = namesOf(at);
  const known = candidates.find((placed) => placed.names.length > names.length && names.every((name, depth) => placed.names[depth] === name));
  if (known !== undefined) return known;
  const onTheWay = candidates.length > 0 && walking !== null ? topAtAboveOrInside(walking.real, walking.fuse) : null;
  if (onTheWay !== null) return { top: onTheWay, names: namesOf(onTheWay) };
  return heldAmong(names, candidates, tops, listings, { first: true })[0] ?? null;
}

/* Each of `candidates`, in order, that the folder a walk stands in at the
 * path whose names are `at` holds (`holds`), or only the first with `first`.
 * A look that fails (`HolderUnseen`) throws only where none is held. */
function heldAmong(at: readonly string[], candidates: readonly PlacedTop[], tops: GateTops, listings: Listings, { first }: { first: boolean }): PlacedTop[] {
  const held: PlacedTop[] = [];
  let unseen: HolderUnseen | undefined;
  for (const placed of candidates) {
    try {
      if (!holds(at, placed, tops, listings)) continue;
    } catch (err) {
      if (!(err instanceof HolderUnseen)) throw err;
      unseen ??= err;
      continue;
    }
    held.push(placed);
    if (first) break;
  }
  if (held.length === 0 && unseen !== undefined) throw unseen;
  return held;
}

/* Whether the paths and the listings alone leave open that the folder a walk
 * stands in, at the path whose names are `at`, holds `top` (`holds`). They
 * don't where `at` is as deep as the top's path or deeper, or where the two
 * paths give two names at one depth that the folder that holds both lists
 * apart (`listedApart`): those find two entries, so the folder at `at` holds
 * nothing of the top's, whatever the other depths show. anton's
 * `StartGate.may_hold` tells it the same way. */
function mayHold(at: readonly string[], top: PlacedTop, listings: Listings): boolean {
  if (at.length >= top.names.length) return false;
  for (let depth = 1; depth < at.length; depth++) {
    if (at[depth] !== top.names[depth] && listedApart(at.slice(0, depth + 1), top.names.slice(0, depth + 1), listings)) return false;
  }
  return true;
}

/* Whether the folder that holds the last names of the paths whose names are
 * `mine` and `theirs`, which `mine` names without its last name and a walk
 * stood in, lists both byte for byte, and the two aren't one name once
 * folded (`foldToOneName`), so they find two entries there. Its listing
 * (`listed`) reads its names and asks nothing of a mount on one of them, and
 * a name it shows byte for byte is that entry. A CIFS share mounted with
 * nocase over a server that keeps case, or an ntfs3 disk mounted with
 * nocase, can list both SHARE and share and find SHARE's entry by either, so
 * two such names may find one entry. */
function listedApart(mine: readonly string[], theirs: readonly string[], listings: Listings): boolean {
  const names = listed(path.join(...mine.slice(0, -1)), listings);
  const myName = mine[mine.length - 1];
  const theirName = theirs[theirs.length - 1];
  return names !== null && names.has(myName) && names.has(theirName) && !foldToOneName(myName, theirName);
}

/* Whether the folder a walk stands in, at the path whose names are `at`,
 * holds `top`, as an entry or further down. It does when that folder is the
 * folder at the top's path cut to as many names as `at` has. Some
 * filesystems find one entry by more than one name, but each spelling of a
 * name is one name, so the two paths are compared a name at a time from
 * `/`. Where the names at one depth are the same, they find one entry in the
 * one folder that holds both. Where they differ, the folder that holds both
 * is one the walk stood in. Where its listing tells the two names apart at
 * any depth (`mayHold`), the folder at `at` holds nothing of the top's, and
 * nothing on the top's way is looked at. Otherwise each depth where they
 * differ is asked, from `/` down, whether they find one entry (`sameEntry`).
 * Where they don't, the folder at `at` holds nothing of the top's, and
 * nothing below that folder on the top's way is looked at, since that folder
 * may be another account's, which may swap a name in it for a link to its
 * own mount; a look that fails ends the comparison too. A bind mount can
 * show the folder that holds a top at another path, which this comparison
 * doesn't take as that folder, but a lookup there reaches the top's mount
 * only where the kernel shows that mount there too, and then the table gives
 * it a line of its own, as another top. */
function holds(at: readonly string[], top: PlacedTop, tops: GateTops, listings: Listings): boolean {
  if (!mayHold(at, top, listings)) return false;
  for (let depth = 1; depth < at.length; depth++) {
    if (at[depth] !== top.names[depth] && !sameEntry(at.slice(0, depth + 1), top.names.slice(0, depth + 1), top.top, tops)) return false;
  }
  return true;
}

/* Whether the paths whose names are `mine`, on a walk's way, and `theirs`,
 * above the top `top`, which end in two names of one folder that its listing
 * doesn't tell apart (`mayHold`), find one entry there: as two names that
 * fold to one name, which a CIFS share or an ntfs3 disk mounted with nocase
 * can list both of and find one entry by, where the walk's path spells the
 * name another way, or where the user may search the folder but not list it.
 * The entry `theirs` names is looked at by an lstat of its path as the table
 * spells it, at most once per start or check (`FuseMountsSync.seen`), and
 * compared with the walk's own entry there by device and inode, which name a
 * folder whatever spelling of its path a look took. That look is the only
 * one off the walk's way, and a walk asks for it only where its answer can
 * change the verdict (`firstHeld`). Every name above that lstat's last name
 * is one the walk looked up and found to be no link, or one an earlier such
 * look showed is the same entry, and its last name is not followed, so it
 * follows no link another account can put in. The table's paths are the
 * kernel's own, and the walk compares no top inside another (`placedTops`),
 * so no name on that path sat at or below another account's mount when the
 * table was read. A mount that account makes on that entry after the table
 * was read, as on its own home folder, gets the look, and a program there
 * that never answers holds the start or the check. A look that ends as every
 * lookup of the user's ends there (`GATE_WALK_ENDS`), as at a folder removed
 * since the table was read, finds no entry the walk can stand in, and any
 * other error, as EIO, throws `HolderUnseen`, which names that folder, here
 * and at each later compare that needs that look. The walk's own entry there
 * is looked at by an lstat of its path, at most once per start or check too
 * (`FuseMountsSync.walked`), however many tops it is compared for.
 * cowork-server's `StartGate.same_entry` and anton's look the same way. */
function sameEntry(mine: readonly string[], theirs: readonly string[], top: string, tops: GateTops): boolean {
  const holder = path.join(...theirs);
  if (!tops.seen.has(holder)) tops.seen.set(holder, holderLook(holder));
  const looked = tops.seen.get(holder) ?? null;
  if (looked === null) return false;
  if (typeof looked !== 'string') throw new HolderUnseen(holder, top, { cause: looked.failure });
  const own = path.join(...mine);
  if (!tops.walked.has(own)) {
    const walked = fs.lstatSync(own, { bigint: true });
    tops.walked.set(own, `${walked.dev}:${walked.ino}`);
  }
  return looked === tops.walked.get(own);
}

/* What an lstat of the folder at `holder`, which holds the top of a FUSE
 * mount another account made, finds (`HolderLook`). */
function holderLook(holder: string): HolderLook {
  try {
    const seen = fs.lstatSync(holder, { bigint: true });
    return `${seen.dev}:${seen.ino}`;
  } catch (err) {
    return GATE_WALK_ENDS.has(errorCode(err) ?? '') ? null : { failure: err };
  }
}

/* The tops of FUSE mounts another account made that the folder at the real
 * path `folder` holds at any depth, in order, each with `under`, its path
 * below `folder` as `folder` spells it, which may differ from the table's
 * spelling, as in case. Each such top changes what a check below `folder`
 * finds, so each is asked about (`heldAmong`), and a look that fails throws
 * only where none is held. */
function othersTopsUnder(folder: string, fuse: FuseMountsSync, listings: Listings): { top: string; under: string }[] {
  const names = namesOf(folder);
  const below = fuse.placed().filter((placed) => placed.names.length > names.length);
  return heldAmong(names, othersAmong(folder, below, listings, (top) => isOthersFuseSync(fuse, top)), fuse, listings, { first: false }).map(({ top, names: topNames }) => ({
    top,
    under: path.join(folder, ...topNames.slice(names.length)),
  }));
}

/* The first top of a FUSE mount another account made that the folder at the
 * real path `folder` holds at any depth, where a start gate's walk went all
 * the way to it, taking one it holds with no look first, and then one the
 * table names inside `folder` (`firstHeld`), or null. */
function topHeldBelow(folder: string, fuse: FuseMountsSync, listings: Listings): string | null {
  const depth = namesOf(folder).length;
  const below = fuse.placed().filter((placed) => placed.names.length > depth);
  return firstHeld(folder, othersAmong(folder, below, listings, (top) => isOthersFuseSync(fuse, top)), fuse, listings, { real: folder, fuse })?.top ?? null;
}

/* The first top of a FUSE mount another account made that the folder at the
 * path `at` holds (`firstHeld`) and whose path below that folder, joined to
 * `at`, is the path `real`, a folder above it or an entry inside it; null
 * where it holds none. A start gate's walk ended early, in the folder at
 * `at`, at the path `real`, with the rest of the path joined on by name
 * (`resolveBesideOthersFuse`). `at` may spell a folder of a top's path
 * another way than the table does, as `SHARE` for `share` on a disk that
 * finds both as one folder, so a top inside `real` counts by its path as the
 * walk spelled it, rather than by the table's. Only a top whose path below
 * `at` leads at, above or inside `real` is asked about, so a top beside the
 * rest of the path, as one deep in another account's home folder beside the
 * user's, is passed over with no look at that account's folder, and a look
 * there that would fail, as with EIO, refuses nothing. Before any such look,
 * a top the table names at, above or inside `real` by its own path is taken
 * (`firstHeld`). anton's and cowork-server's `_top_held_at_above_or_inside`
 * ask about the same tops. */
function topHeldAtAboveOrInside(at: string, real: string, fuse: FuseMountsSync, listings: Listings): string | null {
  const depth = namesOf(at).length;
  const leading = fuse.placed().filter((placed) => placed.names.length > depth && atAboveOrInside(path.join(at, ...placed.names.slice(depth)), real));
  return firstHeld(at, othersAmong(at, leading, listings, (top) => isOthersFuseSync(fuse, top)), fuse, listings, { real, fuse })?.top ?? null;
}

/* Whether the path `top` is the path `real`, a folder above it, or an entry
 * inside it. */
function atAboveOrInside(top: string, real: string): boolean {
  return top === real || isBelowFolder(real, top) || isBelowFolder(top, real);
}

/* The first top, in order, of a FUSE mount another account made that the
 * table names at, above or inside the path `real` (`atAboveOrInside`), by
 * the table's path alone, or null. cowork-server's and anton's
 * `_top_at_above_or_inside` find it the same way. */
function topAtAboveOrInside(real: string, fuse: FuseMountsSync): string | null {
  return [...fuse.candidates.keys()].sort().find((mountPoint) => atAboveOrInside(mountPoint, real) && isOthersFuseSync(fuse, mountPoint)) ?? null;
}

/* The tops among `entries` that a lookup of `name` in the folder at `folder`
 * may reach, by the folder's own listing, in the order a refusal names
 * them, each with `nameUnlisted`, which says that making `name` there would
 * let the lookup go on; none where the listing shows `name` and each top's
 * own name byte for byte, and `name` is no top's own name once both are
 * folded.
 *
 * `entries` are the tops of FUSE mounts another account made that may sit
 * at entries of `folder` (`othersAmong`), none of them at `name` by its own
 * name. Some filesystems find one entry by more than one name and list it by
 * one: vfat, exFAT, a CIFS share and a casefolded ext4 or tmpfs folder
 * ignore case, vfat and exFAT drop the dots at a name's end, a share a
 * Windows server serves drops the spaces there too, vfat finds an entry by
 * its 8.3 short name, as `ANTON~1` for `.anton`, and some filesystems take a
 * name's composed and decomposed Unicode forms as one. Rather than match
 * each such spelling, the check asks the folder: a listing reads its names
 * as bytes, read here as the table's text is (`mountTableText`), and asks
 * nothing of a mount on one of them (`listed`). A name the listing shows
 * byte for byte is that entry, so its lookup reaches no top whose own name
 * the listing shows byte for byte too, unless the two names are one name
 * once folded (`foldToOneName`): a CIFS share mounted with nocase over a
 * server that keeps case, or an ntfs3 disk mounted with nocase, lists both
 * `THEIRMOUNT` and `theirmount` and finds the entry a mount sits on by
 * either. Every other case leaves open which entry a lookup finds, and gives
 * a top: a top whose own name the listing doesn't show, as a mount the table
 * names `ANTON~1` while the folder lists `.anton`, which may sit on any
 * entry there, first; then a top whose own name `name` folds to; and then,
 * where the listing fails, as of a folder the user may search but not list,
 * or shows no `name` at all, as `.anton.` beside a mount on `.anton` or a
 * name not made yet, the rest. Only those last tops, where the listing
 * worked, are `nameUnlisted`: each one's own name is listed and doesn't fold
 * to `name`, so a folder made at `name` is listed by it, and the walk goes
 * on. A top not given can't be reached by a lookup of `name` wherever it
 * sits, so no walk asks whether `folder` holds it (`reachAtAnEntry`).
 * anton's `_tops_the_listing_leaves_open` takes the tops the same way. */
function topsTheListingLeavesOpen(folder: string, name: string, entries: readonly string[], listings: Listings): { top: string; nameUnlisted: boolean }[] {
  if (entries.length === 0) return [];
  const names = listed(folder, listings);
  if (names === null) return entries.map((top) => ({ top, nameUnlisted: false }));
  const unlisted = entries.filter((top) => !names.has(path.basename(top)));
  const folded = entries.filter((top) => !unlisted.includes(top) && foldToOneName(path.basename(top), name));
  const leftOpen = [...unlisted, ...folded].map((top) => ({ top, nameUnlisted: false }));
  if (names.has(name)) return leftOpen;
  return [...leftOpen, ...entries.filter((top) => !unlisted.includes(top) && !folded.includes(top)).map((top) => ({ top, nameUnlisted: true }))];
}

/* A top of a FUSE mount another account made that a walk met: at the path
 * it walked or a folder above it, or, with `beside`, in a folder on the way
 * whose listing left the way open (`topsTheListingLeavesOpen`). `missing` is
 * the path of the name the walk would have taken there, where the folder's
 * listing shows that top's own name and doesn't show that name, which
 * doesn't fold to it, so making a folder there lets the walk go on. */
type TopReached = { top: string; beside: boolean; missing?: string };

/* The tops placed for a walk (`placedTops`) one name below the folder at the
 * path `at`, which may sit at its entries, in order. */
function entryTopsOf(at: string, tops: GateTops): PlacedTop[] {
  const depth = namesOf(at).length;
  return tops.placed().filter((placed) => placed.names.length === depth + 1);
}

/* The top of a FUSE mount another account made that a lookup of `name` in
 * the folder at the real path `folder` may reach, among `entries`, the tops
 * of such mounts that may sit at that folder's entries (`othersAmong`): one
 * the folder holds, whatever spelling of its path the walk took, whose own
 * name is `name`, or else one the folder's listing leaves open
 * (`topsTheListingLeavesOpen`), with `beside` true, and `missing` where
 * making `name` there would let the walk go on; or null. Only those tops are
 * asked about, the first held in that order, one held with no look first
 * (`firstHeld`), so a top whose own name the listing shows apart from `name`
 * gets no look, and a look at it that would fail refuses nothing. Where one
 * of those tops needs a look and the start gate walks (`walking`), a top the
 * table names at, above or inside the path the walk is walking, as one
 * inside the folder a link of the user's led to, stops the walk first, with
 * no look, as a top it met (`beside` false). anton's and cowork-server's
 * `_reach_at_an_entry` ask about the same tops. */
function reachAtAnEntry(folder: string, name: string, entries: readonly PlacedTop[], tops: GateTops, listings: Listings, walking: Walking | null): TopReached | null {
  if (entries.length === 0) return null;
  const onIt = entries.filter((placed) => placed.names[placed.names.length - 1] === name);
  const leftOpen = topsTheListingLeavesOpen(folder, name, entries.filter((placed) => !onIt.includes(placed)).map(({ top }) => top), listings);
  const byTop = new Map(entries.map((placed) => [placed.top, placed]));
  const held = firstHeld(folder, [...onIt, ...leftOpen.map(({ top }) => byTop.get(top)!)], tops, listings, walking);
  if (held === null) return null;
  const left = leftOpen.find(({ top }) => top === held.top);
  if (left === undefined) return { top: held.top, beside: false };
  return left.nameUnlisted ? { top: held.top, beside: true, missing: path.join(folder, name) } : { top: held.top, beside: true };
}

/* The top of a FUSE mount another account made that a lookup of `name` in
 * the folder at the real path `folder` may reach, where that folder holds
 * such a top as one of its entries (`reachAtAnEntry`), by `fuse`, or null. A
 * folder that may hold no such top as an entry is listed only where a walk's
 * way and a top's way part in a folder above it, and asked nothing for
 * it. `walking` is the path the start gate's walk is walking, or null for a
 * check after the gate (`firstHeld`). */
function topNameMayReach(folder: string, name: string, fuse: FuseMountsSync, listings: Listings, walking: string | null): TopReached | null {
  const entries = othersAmong(folder, entryTopsOf(folder, fuse), listings, (top) => isOthersFuseSync(fuse, top));
  return reachAtAnEntry(folder, name, entries, fuse, listings, walking === null ? null : { real: walking, fuse });
}

/* Where `resolveBesideOthersFuse` found a path leads: a top it met
 * (`TopReached`); or else `real`, its real path. `ended` is true where an
 * error in the walk's ends stopped the walk early: `real` is then the name
 * it stopped at with the rest of the path joined on by name, unresolved,
 * which a later lookup would resolve again from the start. `stoodIn` is the
 * last folder the walk stood in, by the real path it gave: `real` itself for
 * a walk that went all the way, or else the folder that holds the name it
 * stopped at. cowork-server's and anton's `_GateReach` say the same. */
type GateReach = TopReached | { real: string; ended: boolean; stoodIn: string };

/* Where the path `entry` leads, as the kernel resolves it: one name at a time
 * from `/`, or from the working folder for a relative path, following each
 * link by its text (`linkSteps`), at most `LINKS_FOLLOWED_MAX` of them, so
 * each `..` after a link is the kernel's, reading each name as a link
 * (readlink) rather than looking it up. It is a top of a FUSE mount another
 * account made (`isOthersFuseSync`) at `entry` or at a folder above it, or
 * else `{ real }`, the real path of `entry`. It looks a name up only once
 * `fuse` shows that no such top sits at that name: in a folder that holds
 * such a top as one of its entries, whatever spelling of its path the walk
 * took (`holds`), it goes on only with a name the folder's listing shows
 * byte for byte, that is no such top's own name and folds to none, while the
 * listing shows each such top's own name byte for byte too
 * (`topNameMayReach`). A top's own name stops the walk at that top, and any
 * other case stops it with the top it can't tell the way apart from
 * (`beside`). So no lookup reaches that account's daemon, which would answer
 * one as it likes, with an error included, or not at all. A folder that
 * holds no such top as an entry is walked by any name. `listings` keeps the
 * listings the walk reads, for a caller that asks more of the folders it
 * stood in. Throws where a name on the way can't be read, ENOENT included,
 * except for an error in `walkEnds`, which ends the walk there (`ended`),
 * unless a `..` is among the rest of the path: the kernel's lookup ends at
 * that name, but the rest is then judged by its names, and where that `..`
 * leads depends on where the name it climbs from leads. Throws
 * `LinkTextNotUtf8` for a link whose text is no valid UTF-8 (`linkTextAt`),
 * ELOOP past `LINKS_FOLLOWED_MAX` links, whatever `walkEnds` holds, and
 * `HolderUnseen` where the look at a folder that holds such a top fails
 * (`sameEntry`) and no other such top decides (`firstHeld`). At each folder
 * of the way it asks only about a top whose own name is the next name, or
 * one the folder's listing leaves open (`reachAtAnEntry`), so a look off the
 * way that fails, as at another account's home folder beside the user's in
 * a `/home` the user may search but not list, refuses nothing where its
 * answer can't change the verdict. With `onTheWay`, as the start gate walks, it
 * takes before any such look a top the table names at, above or inside the
 * path it is walking, the folders it resolved with the rest of the names
 * joined on, where no `..` is among them (`firstHeld`). anton's and
 * cowork-server's `_resolve_beside_others_fuse` walk a path the same way,
 * and cowork-server's takes such a top the same way. */
function resolveBesideOthersFuse(entry: string, fuse: FuseMountsSync, walkEnds: ReadonlySet<string> = NO_WALK_ENDS, listings: Listings = new Map(), { onTheWay }: { onTheWay: boolean } = { onTheWay: false }): GateReach {
  // Another account's mount at the root folder holds every path.
  if (isOthersFuseSync(fuse, path.sep)) return { top: path.sep, beside: false };
  let followed = 0;
  let { at, names } = linkSteps(entry, process.cwd());
  while (names.length > 0) {
    const name = names.shift()!;
    if (name === '..') {
      at = path.dirname(at);
      continue;
    }
    const next = path.join(at, name);
    if (isOthersFuseSync(fuse, next)) return { top: next, beside: false };
    const walking = onTheWay && !names.includes('..') ? path.join(next, ...names) : null;
    const reached = topNameMayReach(at, name, fuse, listings, walking);
    if (reached !== null) return reached;
    let target: string;
    try {
      target = linkTextAt(next);
    } catch (err) {
      if (err instanceof LinkTextNotUtf8) throw err;
      if (walkEnds.has(errorCode(err) ?? '') && !names.includes('..')) return { real: path.join(next, ...names), ended: true, stoodIn: at };
      // Not a link, as a folder is not.
      if (errorCode(err) !== 'EINVAL') throw err;
      at = next;
      continue;
    }
    if (++followed > LINKS_FOLLOWED_MAX) throw Object.assign(new Error(`ELOOP: too many links, ${entry}`), { code: 'ELOOP' });
    const link = linkSteps(target, at);
    at = link.at;
    names = [...link.names, ...names];
  }
  return { real: at, ended: false, stoodIn: at };
}

/* Whether the mount point `mountPoint` sits at or below one of the entries
 * `names` of the folder at `folder`. */
function isAtOrBelowAny(folder: string, names: readonly string[], mountPoint: string): boolean {
  return names.some((name) => mountPoint === path.join(folder, name) || mountPoint.startsWith(path.join(folder, name) + path.sep));
}

/* What a check after the start gate names, as the top of a FUSE mount
 * another account made, for a walk that failed with `err`: the link whose
 * text is no valid UTF-8 (`LinkTextNotUtf8`), since the kernel follows its
 * bytes wherever they lead; otherwise null. */
function topInPlaceOf(err: unknown): string | null {
  return err instanceof LinkTextNotUtf8 ? err.link : null;
}

/** A link whose text is no valid UTF-8, at `link`, met on the way to a path
 *  the Linux mount table is asked about. Node reads a path as UTF-8 text, so
 *  it would read such a link's text with each such byte replaced, and name a
 *  path that isn't there, while the kernel follows the link's own bytes,
 *  wherever they lead: into another account's FUSE mount, as one that
 *  account planted while an older build left a folder open. So the walk
 *  can't tell where such a path leads, and the start gate refuses it
 *  (`folder-unresolved`), and the checks after it refuse it too. */
export class LinkTextNotUtf8 extends Error {
  readonly code = 'EILSEQ';

  constructor(readonly link: string) {
    super(`EILSEQ: the text of the link at ${link} is no valid UTF-8`);
    this.name = 'LinkTextNotUtf8';
  }
}

/* The text of the link at `link`, read as its bytes, which must come back
 * the same from a UTF-8 decode and encode; otherwise `LinkTextNotUtf8`.
 * Throws as readlink does where `link` is no link or can't be read. */
function linkTextAt(link: string): string {
  const bytes = fs.readlinkSync(link, { encoding: 'buffer' });
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new LinkTextNotUtf8(link);
  return text;
}

/* The top of a FUSE mount another account made at the folder that holds
 * `entry`, or above it, as the kernel resolves that folder's path
 * (`resolveBesideOthersFuse`), or at the name `entry` itself, not followed,
 * or one a lookup of that name may reach in a folder that holds such a top
 * (`topNameMayReach`), by the Linux mount table `fuse`, or null. An lstat of
 * the name follows no link there, but still reaches that account's daemon
 * where the name is such a top, so a look at the name asks this first.
 * Throws as `resolveBesideOthersFuse` does. */
function othersFuseAtName(entry: string, fuse: FuseMountsSync): string | null {
  const listings: Listings = new Map();
  const resolved = resolveBesideOthersFuse(path.dirname(entry), fuse, NO_WALK_ENDS, listings);
  if ('top' in resolved) return resolved.top;
  const name = path.basename(entry);
  const named = path.join(resolved.real, name);
  if (isOthersFuseSync(fuse, named)) return named;
  return topNameMayReach(resolved.real, name, fuse, listings, null)?.top ?? null;
}

/* What a check after the start gate names, as the top of a FUSE mount
 * another account made: `top`, with `mount` false for a link named in a
 * top's place (`topInPlaceOf`), and `missing` where the top sits beside a
 * name not made yet, whose making would let the check go on
 * (`TopReached`). */
interface OthersFuseFound {
  top: string;
  mount: boolean;
  missing?: string;
}

/* The top of a FUSE mount another account made at the entry at `entry`, or at
 * a folder above it, as the kernel resolves its path
 * (`resolveBesideOthersFuse`), by the Linux mount table, found before any
 * lookup of it, as `OthersFuseFound`, or null. That account's daemon answers
 * every read there and gets every write, whatever owner it reports.
 * Synchronous, so a pin, a reader or a writer, which must answer at once,
 * asks it before anything else (`refusalOfHome`, `refusalOfFileAt`). A top in
 * a folder on the way whose listing leaves the way open counts too, and so
 * does a link on the way whose text is no valid UTF-8, since the kernel
 * follows its bytes wherever they lead, named in the top's place
 * (`topInPlaceOf`). Where the walk fails, as where a look at a folder off the
 * way fails (`HolderUnseen`) or a name on the way can't be read, a top the
 * table names at or above `entry` as given still counts
 * (`foundPastFailure`). Null off Linux, at once while the table lists no
 * FUSE mount another account could have made, and where a name on the way
 * can't be read and no top sits on that path as given. Throws
 * `MountTableUnread` where the table can't be read. */
function othersFuseFound(entry: string, platform: NodeJS.Platform): OthersFuseFound | null {
  const fuse = fuseMountsSync(platform);
  if (fuse === null) return null;
  try {
    const resolved = resolveBesideOthersFuse(entry, fuse);
    if (!('top' in resolved)) return null;
    return resolved.missing === undefined ? { top: resolved.top, mount: true } : { top: resolved.top, mount: true, missing: resolved.missing };
  } catch (err) {
    return foundPastFailure(err, entry, fuse, { inside: false });
  }
}

/* What a check after the start gate still names for the path `entry` where
 * its walk there failed with `err`: the link whose text is no valid UTF-8
 * (`topInPlaceOf`), in a top's place; otherwise the first top of a FUSE
 * mount another account made that the table `fuse` names at or above
 * `entry` as the check was given it, or inside it too with `inside`
 * (`topOnThePathAsSpelled`), with no look, whatever failed: a look at a
 * folder off the walk's way (`HolderUnseen`), as the start gate refuses by
 * such a top in place of that look, or a name on the way, as on EIO, which
 * the next lookup may pass; otherwise null. */
function foundPastFailure(err: unknown, entry: string, fuse: FuseMountsSync, { inside }: { inside: boolean }): OthersFuseFound | null {
  const link = topInPlaceOf(err);
  if (link !== null) return { top: link, mount: false };
  const top = topOnThePathAsSpelled(entry, fuse, { inside });
  return top === null ? null : { top, mount: true };
}

/* The refusal of the sidecar's start from the home at `home`, by the Linux
 * mount table read now, whether or not the home's pass has run or reached
 * such a mount: `others-fuse-mount` for a home at or below the top of a FUSE
 * mount another account made (`othersFuseTopRefusal`), or else
 * `another-owner-in-home` naming the top of each such mount in the home
 * (`othersFuseInHome`), as one made after the pass read the table, whose
 * daemon may never answer the pass's look at it, or one at or below `uv` in
 * a home whose marker shows, where no verdict on `uv` runs. A mount in the
 * home counts by its path, and by the home's own names compared with the
 * table's a name at a time (`othersTopsUnder`), whatever spelling of the
 * home's path the walk took. A mount found by its path counts even where
 * that comparison then fails, as where a look at a folder off the home's
 * way fails (`HolderUnseen`), and where the walk to the home fails, as where
 * such a look or a name on the way fails, a mount the table names at, above
 * or inside the home's path as given counts (`topOnThePathAsSpelled`). A
 * link on the way to the home whose text is no valid UTF-8 counts as such a
 * top, as `othersFuseFound` takes it. `mount-table-unread` where the table
 * can't be read. Null off Linux, at once while the table lists no FUSE mount
 * another account could have made, and where the home can't be read and no
 * top was found by its path. */
function othersFuseInHomeRefusal(home: string, platform: NodeJS.Platform): PrivateFolderError | null {
  let fuse: FuseMountsSync | null;
  try {
    fuse = fuseMountsSync(platform);
  } catch (err) {
    if (err instanceof MountTableUnread) return err.refusalOf(home);
    throw err;
  }
  if (fuse === null) return null;
  let byPath: string[] = [];
  const refusalFor = (mounted: string[]) => foreignEntriesRefusal(mounted, { mounts: new Set(mounted) });
  try {
    const listings: Listings = new Map();
    const resolved = resolveBesideOthersFuse(home, fuse, NO_WALK_ENDS, listings);
    if ('top' in resolved) return othersFuseTopRefusal(resolved.missing === undefined ? { top: resolved.top, mount: true } : { top: resolved.top, mount: true, missing: resolved.missing });
    byPath = othersFuseInHomeByPath(resolved.real, fuse);
    const held = othersTopsUnder(resolved.real, fuse, listings).filter(({ under }) => othersFuseInHome(resolved.real, under)).map(({ top }) => top);
    const mounted = [...new Set([...byPath, ...held])].sort();
    return mounted.length === 0 ? null : refusalFor(mounted);
  } catch (err) {
    const top = topInPlaceOf(err);
    if (top !== null) return new PrivateFolderError('another-owner', top);
    if (byPath.length > 0) return refusalFor(byPath);
    // The walk failed before a top was found by the home's real path: the table's tops on its path as given still count.
    const above = topOnThePathAsSpelled(home, fuse, { inside: false });
    if (above !== null) return othersFuseTopRefusal({ top: above, mount: true });
    const spelled = pathAsSpelled(home);
    const inHome = spelled === null ? [] : othersFuseInHomeByPath(spelled, fuse);
    return inHome.length === 0 ? null : refusalFor(inHome);
  }
}

/* The tops of FUSE mounts another account made that the table `fuse` names
 * in the home at the path `home` (`othersFuseInHome`), by the table's path
 * alone, in order. */
function othersFuseInHomeByPath(home: string, fuse: FuseMountsSync): string[] {
  return [...fuse.candidates.keys()].filter((mountPoint) => othersFuseInHome(home, mountPoint) && isOthersFuseSync(fuse, mountPoint)).sort();
}

/* The top of a FUSE mount another account made at the folder at `folder`, or
 * at a folder above it, as the kernel resolves its path
 * (`resolveBesideOthersFuse`), or else the first top, in order, of one below
 * it, by its path, or by the folder's own names compared with the table's a
 * name at a time (`othersTopsUnder`), by the Linux mount table, found before
 * any lookup at or below such a top, as `OthersFuseFound`, with `missing`
 * where the top sits beside a name not made yet on the way, or null
 * (`refusalOfFolderTree`). A top found by its path counts even where that
 * comparison then fails, as where a look at a folder off the folder's way
 * fails (`HolderUnseen`), and where the walk to the folder fails, as where
 * such a look or a name on the way fails, a top the table names at, above
 * or inside the folder's path as given counts (`foundPastFailure`). A link
 * on the way whose text is no valid UTF-8 counts as such a top, as
 * `othersFuseFound` takes it. Null off Linux, at once while the table lists
 * no FUSE mount another account could have made, and where a name on the
 * way can't be read and no top was found by its path, a folder that is not
 * there included, as `othersFuseFound` takes it. Throws `MountTableUnread`
 * where the table can't be read. */
function othersFuseAtOrBelow(folder: string, platform: NodeJS.Platform): OthersFuseFound | null {
  const fuse = fuseMountsSync(platform);
  if (fuse === null) return null;
  let byPath: string[] = [];
  try {
    const listings: Listings = new Map();
    const resolved = resolveBesideOthersFuse(folder, fuse, NO_WALK_ENDS, listings);
    if ('top' in resolved) return resolved.missing === undefined ? { top: resolved.top, mount: true } : { top: resolved.top, mount: true, missing: resolved.missing };
    byPath = othersTopsBelowByPath(resolved.real, fuse);
    const [mounted] = [...byPath, ...othersTopsUnder(resolved.real, fuse, listings).map(({ top }) => top)].sort();
    return mounted === undefined ? null : { top: mounted, mount: true };
  } catch (err) {
    const link = topInPlaceOf(err);
    if (link !== null) return { top: link, mount: false };
    return byPath.length > 0 ? { top: byPath[0], mount: true } : foundPastFailure(err, folder, fuse, { inside: true });
  }
}

/* The tops of FUSE mounts another account made that the table `fuse` names
 * below the folder at the path `folder`, by the table's path alone, in
 * order. */
function othersTopsBelowByPath(folder: string, fuse: FuseMountsSync): string[] {
  return [...fuse.candidates.keys()].filter((mountPoint) => mountPoint.startsWith(folder + path.sep) && isOthersFuseSync(fuse, mountPoint)).sort();
}

/* The first top, in order, of a FUSE mount another account made at or below
 * one of the entries `names` of the folder at `dir`, by its path, or by the
 * names of such an entry's path compared with the table's a name at a time
 * (`othersTopsUnder`), or one a lookup of such a name may reach where `dir`
 * holds such a top as one of its entries (`topNameMayReach`), by the Linux
 * mount table (`isFuseMountOfAnotherAccount`), named under `dir`, as
 * `OthersFuseFound`, with `missing` where making that name lets the check go
 * on, or null. It looks a name up only once that rule passed it. A top found
 * by its path counts even where the look by the rule then fails. Null off
 * Linux, and where `dir` or a name can't be read, or a look at a folder off
 * the way fails (`HolderUnseen`), and no top was found by its path. Throws
 * `MountTableUnread` where the table can't be read. */
function othersFuseBelow(dir: string, names: readonly string[], platform: NodeJS.Platform): OthersFuseFound | null {
  const fuse = fuseMountsSync(platform);
  if (fuse === null) return null;
  let real = dir;
  let atOrBelow: string[] = [];
  try {
    real = fs.realpathSync.native(dir);
    atOrBelow = [...fuse.candidates.keys()].filter((mountPoint) => isAtOrBelowAny(real, names, mountPoint) && isOthersFuseSync(fuse, mountPoint)).sort();
    const listings: Listings = new Map();
    const reached: { top: string; missing?: string }[] = atOrBelow.map((top) => ({ top }));
    for (const name of names) {
      const met = topNameMayReach(real, name, fuse, listings, null);
      const below = met === null ? topsBelowName(path.join(real, name), fuse, listings)[0] : undefined;
      if (met !== null) reached.push(met.missing === undefined ? { top: met.top } : { top: met.top, missing: met.missing });
      else if (below !== undefined) reached.push({ top: below });
    }
    const [mounted] = reached.sort((one, other) => (one.top < other.top ? -1 : one.top > other.top ? 1 : 0));
    if (mounted === undefined) return null;
    const found: OthersFuseFound = { top: namedUnder(dir, real, mounted.top), mount: true };
    return mounted.missing === undefined ? found : { ...found, missing: namedUnder(dir, real, mounted.missing) };
  } catch (err) {
    if (atOrBelow.length > 0) return { top: namedUnder(dir, real, atOrBelow[0]), mount: true };
    const top = topInPlaceOf(err);
    return top === null ? null : { top: namedUnder(dir, real, top), mount: false };
  }
}

/* `entry` named under `dir`, whose real path is `real`, where it sits there
 * by its path; otherwise as it is, as a top the table spells another way. */
function namedUnder(dir: string, real: string, entry: string): string {
  return entry === real || entry.startsWith(real + path.sep) ? path.join(dir, path.relative(real, entry)) : entry;
}

/* The tops of FUSE mounts another account made below the entry at `entry`,
 * by the names of its path compared with the table's (`othersTopsUnder`);
 * none where nothing is there. */
function topsBelowName(entry: string, fuse: FuseMountsSync, listings: Listings): string[] {
  try {
    return othersTopsUnder(entry, fuse, listings).map(({ top }) => top);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return [];
    throw err;
  }
}

/**
 * The start gate: on Linux, the refusal of Cowork's start when the top of a
 * FUSE mount another account made (`isOthersFuseSync`: anyone but the user,
 * root and the administrators) sits at, above or inside one of the folders it
 * guards (`StartGateFolders`), or when the mount table can't be read, or
 * null. Boot asks it once, before anything reads, writes, pins, walks or
 * looks up those folders: the token store, the legacy migration, boot's pins,
 * the home pass and the sidecar's start (`passStartGate` in start-gate.ts).
 * That account's daemon answers every lookup there as it likes, with any
 * owner, mode or error, or never.
 *
 * It reads the mount table once and asks nothing of a mount's program. It
 * resolves each folder's path one name at a time as the kernel does,
 * following each link, and checks each name against the table before it reads
 * it (`resolveBesideOthersFuse`), so it looks no name up at or below such a
 * top. Some filesystems find one entry by more than one name, as a case
 * variant, a name with a dot at its end, an 8.3 short name or another
 * Unicode form of it, and list it by one. So in a folder that holds such a
 * top as one of its entries, whatever spelling of its path the walk took
 * (`holds`), the walk goes on only with a name the folder's listing shows
 * byte for byte, that is no such top's own name and folds to none, while the
 * listing shows each such top's own name byte for byte too
 * (`topsTheListingLeavesOpen`). Any other name, a name not made yet included,
 * or a listing that fails, refuses the start, naming that top
 * (`others-fuse-beside`), and where making the name lets the walk go on, the
 * message says to make it (`missing`). A folder that holds no such top as an
 * entry is walked by any name. The gate tells which folders hold such a top
 * by comparing the walk's path with each top's a name at a time, and looks
 * at a folder off the walk's way only where the two ways part in a folder
 * whose listing can't tell the two names apart, at most once per start
 * (`sameEntry`), and only for a top that would change the verdict if that
 * folder held it, where no such top is held with no look at all and no top
 * the table names at, above or inside the path the walk is walking, by its
 * own path, refuses the start first, as one inside the folder the user's own
 * link leads to (`firstHeld`): at a folder's entries, one whose own name is
 * the next name or one the listing leaves open; where the walk ended early,
 * one whose path leads at, above or inside the rest of the path; and at the
 * walk's end, any top below the folder. Where that look fails for a reason
 * that ends no lookup of the user's, as EIO, it refuses the start, naming
 * that folder (`holder-unseen`), once every folder is judged and no mount
 * refused one, since that refusal can only say to start Cowork again; a top
 * the table names at, above or inside the folder's own path, which needs no
 * look, refuses that folder in its place (`topOnThePathAsSpelled`). It looks
 * nothing up on another account's way to its own mount where that way parts
 * from the walk's at a folder whose listing shows both names apart, as at
 * another account's mount in its own home. It fails closed: a table it can't
 * read, ENOENT included, refuses the start. Every FUSE line of the table
 * counts, not only the last at its mount point (`fuseMountCandidates`). A
 * name that isn't there or isn't a folder, one in a folder the user may not
 * search, and a FUSE
 * mount whose program is gone, which the table lists as no other account's
 * (`GATE_WALK_ENDS`), each end the walk, as they end every lookup of the
 * user's there, and the rest of the path is judged by its names: such a top
 * at, above or inside the path it gives refuses the start, as does one the
 * folder the walk stood in last holds below the name the walk ended at,
 * whatever spelling of that folder's path the walk took, and a `..` among
 * those names refuses it too, since where it leads depends
 * on where the name the walk ended at leads. Any other name on the way it
 * can't read, as on EIO, refuses the start too, since the next lookup may
 * pass it, and so does a path with more links than the kernel follows,
 * which `fs.realpathSync` follows on. An administrator's FUSE mount is no
 * other account's top: of the table's FUSE mounts that neither the user nor
 * root made (`fuseMountCandidates`), the gate keeps only those another
 * account made (`isFuseMountOfAnotherAccountSync`) before it walks, and
 * walks only where one is left, as anton's and cowork-server's gates do. So
 * it reads the account directory only where the table lists a FUSE mount
 * that neither the user nor root made, and beside only an administrator's
 * mount it looks nothing up.
 *
 * A home's account roots and organization roots sit inside it by their
 * names, but a link at the home's `accounts`, at a root's `orgs`, or at a
 * root's own name, as one another account planted while an older build left
 * the folder open, puts a root elsewhere, and Cowork looks up each root's
 * files by its path. So once every folder passed, the gate judges each of
 * those the same way (`dataRootsRefusal`), naming it by its path under the
 * home. That is the only place it looks inside a folder it guards, and only
 * inside a home that passed, which holds no such top, and only at a real
 * path its walk resolved all the way: a folder whose walk ended early is
 * neither listed nor asked anything, since no lookup of the user's gets
 * below it (`rootsIn`).
 *
 * The per-file checks (`refusalOfHome`, `refusalOfFileAt`,
 * `refusalOfFolderTree`, `startRefusalOfHome`) stay as a second line, for a
 * mount made after the gate ran. Off Linux, which lets no other account mount
 * its own filesystem on the user's folder this way, it is a no-op and reads
 * nothing.
 */
export function othersFuseStartRefusal({ homes, others }: StartGateFolders, { platform = process.platform }: PlatformOption = {}): StartRefused | null {
  if (platform !== 'linux') return null;
  let table: string;
  try {
    table = mountTableText(fs.readFileSync(MOUNT_TABLE));
  } catch (err) {
    return new StartRefused({ kind: 'mount-table-unread' }, { cause: err });
  }
  const directory = directoryOnceSync(platform);
  // An administrator's mount is dropped before the walk; the account directory is read only for a mount neither the user nor root made.
  const tops = new Map([...fuseMountCandidates(mountInfoLines(table))].filter(([, mounts]) => mounts.some((mount) => isFuseMountOfAnotherAccountSync(mount, directory))));
  if (tops.size === 0) return null;
  // One gate state for the whole start, so it looks at each folder that holds a top at most once (`sameEntry`).
  const run: GateRun = { fuse: fuseMountsOf(tops, platform, directory), unseen: null };
  const homeRoots: GateRoot[] = [];
  for (const folder of [...homes, ...others]) {
    const judged = gateVerdict({ named: folder, at: folder }, run);
    if (judged instanceof StartRefused) return judged;
    // No lookup of the user's gets below a home whose walk ended early (`rootsIn`), or met a look that failed.
    if (homes.includes(folder) && judged !== null && !judged.ended) homeRoots.push({ named: folder, at: judged.real });
  }
  for (const home of homeRoots) {
    const refused = dataRootsRefusal(home, run);
    if (refused !== null) return refused;
  }
  return run.unseen;
}

/* One start of the gate: the table's FUSE mounts, read once
 * (`FuseMountsSync`), and the refusal for the first look at a folder that
 * holds another account's FUSE mount that failed (`holder-unseen`), held
 * back until every folder is judged (`gateVerdict`), since a refusal by a
 * mount's top names what to unmount, where that one can only say to start
 * Cowork again. anton's `StartGate.refuse` holds such a look back the same
 * way. */
interface GateRun {
  fuse: FuseMountsSync;
  unseen: StartRefused | null;
}

/** The folders the start gate guards (`othersFuseStartRefusal`). */
export interface StartGateFolders {
  /** The Cowork homes. Each one's account roots and organization roots are
   *  guarded too, wherever a link puts them (`dataRootsRefusal`). */
  homes: readonly string[];
  /** The other folders, each by its own path: the legacy `~/.anton`. */
  others: readonly string[];
}

/* A folder the start gate judges: `named` is the path its refusal names, and
 * `at` the path it walks, the real path of the folder that holds it joined
 * with its name, so a walk below a root that passed starts where that root's
 * own walk ended. */
interface GateRoot {
  named: string;
  at: string;
}

/* The start gate's verdict on the folder `root`: its refusal, the real path
 * its walk gave, with whether the walk ended early (`ended`), or null where
 * a look at a folder off the walk's way failed (`HolderUnseen`), which
 * `run` holds back (`GateRun.unseen`). It resolves the folder's path as the
 * kernel does, checking each name against the table before it reads it
 * (`resolveBesideOthersFuse`), and refuses for the top of a FUSE mount
 * another account made at, above or inside the path that gives, or in a
 * folder on the way whose listing left the way open (`others-fuse-beside`),
 * with the name not made yet there that would let the walk go on
 * (`missing`). A top that the last folder the walk stood in holds counts by
 * its path below that folder as the walk spelled it, so a mount inside a
 * folder whose path the walk spelled another way, as a case variant, counts:
 * where the walk went all the way, it stood last in the folder itself, and
 * any top below it counts (`topHeldBelow`); where it ended early, as at a
 * folder the user may not search, it stood last in the folder that holds
 * the name it stopped at, and there only a top whose path below that folder
 * leads at, above or inside the rest of the path counts, and only such a
 * top is asked about (`topHeldAtAboveOrInside`). A top so held is named
 * before one the table names at, above or inside the path by its own path
 * alone (`topAtAboveOrInside`), as anton's and cowork-server's gates name
 * it. At each of those places, the walk takes such a top, at, above or
 * inside the path it is walking, before any look off its way
 * (`firstHeld`). Where a look at a folder off the walk's way fails, a top
 * the table names at, above or inside the folder's path as given refuses
 * the folder with no look; otherwise the failure is held back. Any other
 * error refuses as `folder-unresolved`. */
function gateVerdict({ named, at }: GateRoot, run: GateRun): StartRefused | { real: string; ended: boolean } | null {
  const { fuse } = run;
  const listings: Listings = new Map();
  let resolved: GateReach;
  let held: string | null = null;
  try {
    resolved = resolveBesideOthersFuse(at, fuse, GATE_WALK_ENDS, listings, { onTheWay: true });
    if (!('top' in resolved)) held = resolved.ended ? topHeldAtAboveOrInside(resolved.stoodIn, resolved.real, fuse, listings) : topHeldBelow(resolved.real, fuse, listings);
  } catch (err) {
    if (!(err instanceof HolderUnseen)) return new StartRefused({ kind: 'folder-unresolved', folder: named }, { cause: err });
    const spelled = topOnThePathAsSpelled(at, fuse, { inside: true });
    if (spelled !== null) return new StartRefused({ kind: 'others-fuse-mount', top: spelled, folder: named });
    run.unseen ??= new StartRefused({ kind: 'holder-unseen', holder: err.holder, top: err.top, folder: named }, { cause: err.cause });
    return null;
  }
  if ('top' in resolved) {
    if (!resolved.beside) return new StartRefused({ kind: 'others-fuse-mount', top: resolved.top, folder: named });
    const beside = { kind: 'others-fuse-beside', top: resolved.top, folder: named } as const;
    return new StartRefused(resolved.missing === undefined ? beside : { ...beside, missing: resolved.missing });
  }
  const { real, ended } = resolved;
  // At or above `real` only where the walk ended early, since a walk that went all the way stopped at any such top on it.
  const top = held ?? topAtAboveOrInside(real, fuse);
  return top === null ? { real, ended } : new StartRefused({ kind: 'others-fuse-mount', top, folder: named });
}

/* The first top, in order, of a FUSE mount another account made that the
 * table names at or above the absolute path `entry` as it is spelled, or
 * inside it too with `inside` (`topAtAboveOrInside`); null where none does,
 * or where the path holds a `..` (`pathAsSpelled`). The table names each top
 * by the kernel's own path, every name of it a folder rather than a link, so
 * a top whose path starts with `entry`, name for name, sits inside the
 * folder `entry` names, and one whose path `entry` starts with sits at or
 * above it, with no look at all. The gate refuses a folder by such a top in
 * place of a look that failed on its walk (`gateVerdict`), and so does each
 * check after it (`foundPastFailure`). anton's
 * `_top_on_the_path_as_spelled` finds it the same way. */
function topOnThePathAsSpelled(entry: string, fuse: FuseMountsSync, { inside }: { inside: boolean }): string | null {
  const spelled = pathAsSpelled(entry);
  if (spelled === null) return null;
  return inside ? topAtAboveOrInside(spelled, fuse) : topAtOrAbove(spelled, fuse);
}

/* The absolute path `entry` as it is spelled, normalized, or null where it
 * is relative or holds a `..`, which would take the path up from where a
 * link led, which the spelling doesn't show. */
function pathAsSpelled(entry: string): string | null {
  return path.isAbsolute(entry) && !entry.split(path.sep).includes('..') ? path.normalize(entry) : null;
}

/* The first top, in order, of a FUSE mount another account made that the
 * table names at or above the path `entry`, by the table's path alone, or
 * null. */
function topAtOrAbove(entry: string, fuse: FuseMountsSync): string | null {
  return [...fuse.candidates.keys()].sort().find((mountPoint) => (mountPoint === entry || isBelowFolder(entry, mountPoint)) && isOthersFuseSync(fuse, mountPoint)) ?? null;
}

/* The start gate's refusal for an account root or an organization root of
 * the home `home`, which passed, or null: the home's `accounts` and each
 * account root in it, and the `orgs` of the home and of each account root,
 * with each organization root in it. Each of those folders is judged as the
 * home is (`gateVerdict`), and so is each root in one that is a link, since
 * a link there can lead anywhere, into another account's folder included. A
 * root in one that is a folder sits inside a path already judged. */
function dataRootsRefusal(home: GateRoot, run: GateRun): StartRefused | null {
  const accountRoots = rootsIn(home, ACCOUNTS_DIR, run);
  if (accountRoots instanceof StartRefused) return accountRoots;
  for (const accountRoot of [home, ...accountRoots]) {
    const orgRoots = rootsIn(accountRoot, ORGS_DIR, run);
    if (orgRoots instanceof StartRefused) return orgRoots;
  }
  return null;
}

/* The roots in the folder `name` of the root `root`, each a folder or a link
 * there, once that folder passed the gate's judgment (`gateVerdict`) and each
 * link passed too; or the first refusal. A folder whose walk ended early
 * (`GATE_WALK_ENDS`) holds no root, and is neither listed nor asked anything:
 * no lookup of the user's gets below it, and the path the walk gave keeps
 * the rest of its names unresolved, the link it stopped at included, which a
 * listing would resolve again from the start, with a fresh count of links,
 * as into another account's FUSE mount at the end of a chain of more links
 * than the kernel follows, or past a folder that account opened since. A
 * link there whose walk ended early holds no root either, and nor does a
 * folder or a link whose walk met a look that failed, which the gate holds
 * back (`GateRun.unseen`) and refuses the start for once no folder's walk is
 * refused by a mount. Any other folder
 * is listed by the real path its walk gave, so the listing is of the folder
 * judged. A listing of the folder that itself fails as a walk ends finds no
 * root, since no lookup of the user's gets below there either
 * (`lookupsEndAt`). One that fails at the lstat of one entry, as Node's
 * listing with types does (`isOwnListingFailure`), is no end at the folder,
 * and refuses, as any other failure does. A folder the user
 * may search but not list is no such end: a listing needs its read bit,
 * while a lookup by name, as Cowork's of each account root and organization
 * root, needs only its search bit, so a root there that the gate can't see
 * is one Cowork can still reach. So that listing refuses, as any other
 * failure does, naming the folder. A listed name that holds a byte no valid
 * UTF-8 holds reads with that byte replaced, as Cowork's own listing reads
 * it, and Cowork looks each root up by such a name, or by one it made, so
 * the gate judges the name each of Cowork's lookups gives. */
function rootsIn(root: GateRoot, name: string, run: GateRun): StartRefused | GateRoot[] {
  const folder: GateRoot = { named: path.join(root.named, name), at: path.join(root.at, name) };
  const judged = gateVerdict(folder, run);
  if (judged instanceof StartRefused) return judged;
  if (judged === null || judged.ended) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(judged.real, { withFileTypes: true });
  } catch (err) {
    if (isOwnListingFailure(err) && GATE_WALK_ENDS.has(errorCode(err) ?? '') && lookupsEndAt(judged.real, err)) return [];
    return new StartRefused({ kind: 'folder-unresolved', folder: folder.named }, { cause: err });
  }
  const roots: GateRoot[] = [];
  for (const entry of entries) {
    const found: GateRoot = { named: path.join(folder.named, entry.name), at: path.join(judged.real, entry.name) };
    if (entry.isDirectory()) roots.push(found);
    if (!entry.isSymbolicLink()) continue;
    const linked = gateVerdict(found, run);
    if (linked instanceof StartRefused) return linked;
    if (linked !== null && !linked.ended) roots.push({ named: found.named, at: linked.real });
  }
  return roots;
}

/* Whether the listing's error `err` is the folder's own (`scandir`). On a
 * filesystem that gives no entry types, as NFSv3, XFS without ftype or 9p,
 * Node's listing with types looks at each entry by its lstat, and throws the
 * first error that lstat meets (`lstat`): ENOENT for an entry removed since
 * the listing, or for one whose name holds a byte no valid UTF-8 holds,
 * which Node names with that byte replaced. That says nothing of the
 * folder, whose other entries Cowork's lookups still reach. */
function isOwnListingFailure(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.syscall === 'scandir';
}

/* Whether every lookup of a name in the folder at the real path `folder`,
 * whose listing failed with `failure`, an error that ends a walk
 * (`GATE_WALK_ENDS`), ends there too. For EACCES or EPERM, only where the
 * user may not search the folder either (`X_OK`), as one root keeps at 0700:
 * a folder the user may search but not list, as one at 0311 or 0711, lets
 * each lookup by name through. `rootsIn` asks this only of a folder whose
 * walk went all the way, so `folder` is its real path, every name of which
 * the gate judged by the table before, and this look at it reaches no
 * daemon of another account's. A search check that fails for any other
 * reason can't tell, and so counts as no end. */
function lookupsEndAt(folder: string, failure: unknown): boolean {
  const code = errorCode(failure);
  if (code !== 'EACCES' && code !== 'EPERM') return true;
  try {
    fs.accessSync(folder, fs.constants.X_OK);
    return false;
  } catch (err) {
    return GATE_WALK_ENDS.has(errorCode(err) ?? '');
  }
}

/**
 * Give, once, every file under the legacy `~/.anton` at `dir` that has a second
 * name another account may have made its own inode: a regular file with more
 * than one name that is not `isOwnHardLink`. Its other name shares its inode,
 * so the user's later writes would reach that name, even through a descriptor
 * opened before. Its data goes to a new file under the same name, which keeps
 * the owner's bits and drops the group and other bits (`rewriteAsSingleName`),
 * as anton's own walk of `~/.anton` does, so an executable there stays
 * runnable. The other name keeps only what it already had. Every other mode
 * under `dir` stays as it is. The home pass never walks this folder.
 *
 * anton trusts the marker this writes as proof that its own walk of `~/.anton`
 * found nothing to refuse. So an entry another account owns, or a folder the
 * user can't open, is left as it is, and the pass then records no marker and
 * returns `left-unchecked`: it runs again at the next launch, and anton's walk
 * refuses that entry by name. An entry root owns is left the same way, never
 * entered, since anton's walk takes root's entries by a rule this pass does
 * not apply in full (`LEGACY_ANTON_CUT`): anton's walk then runs and decides,
 * and once it writes the marker, this pass stops too. anton writes it only
 * when its walk passes over none of root's entries, so while one it passes
 * over is there, this pass runs at every launch until the user owns it. It
 * never rejects.
 */
export async function cutForeignHardLinksOnce(dir: string, { platform = process.platform }: PlatformOption = {}): Promise<OncePassResult> {
  if (platform === 'win32') return { kind: 'skipped', reason: 'windows' };
  return runOncePass(dir, LEGACY_ANTON_CUT, { platform });
}

/** What the caller found about `checkPrivateTreeOnce`'s folder before the check. */
export interface PrivateTreeOptions extends PlatformOption {
  /** False on a filesystem that records no owner, as `pinPrivateDir` finds it
   *  on POSIX, or on a Windows volume that keeps no access lists or records no
   *  owner (`restrictToOwnerOnWindows`). Every entry there reports the same
   *  foreign owner, so the check compares no owner, refuses no entry it can't
   *  read, and still makes its cuts. */
  ownershipRecorded?: boolean;
  /** True when the caller closed the folder above in this run
   *  (`PinnedFolder.closedThisRun`). It may have been open to other accounts
   *  until then, so the marker counts for nothing and every entry is checked
   *  again. */
  closedThisRun?: boolean;
  /** Windows: the verdict on each of `privateTreeMarkers(dir)` that exists,
   *  from the owner read that ran with the folder's other owners. */
  markerOwners?: ReadonlyMap<string, OwnerVerdict>;
}

/**
 * Check, once, everything below `dir`, a folder that must hold only the user's
 * entries but that an older build left open to other accounts: a repository's
 * `.claude-mindshub/config`. The caller runs it once the folder above is
 * private, so no other account can open a folder there after the check. An
 * entry another account made there keeps whatever the CLI later writes into it
 * or through it, so the first one found is returned as `refused`, without the
 * marker, and the caller refuses the folder until it is removed. A marker
 * counts only when it is the user's (`isOwnMarker`), so another account can't
 * skip the check by planting one, and only in a run whose caller found the
 * folder above already closed (`closedThisRun` false): another account may
 * have added an entry while it was open.
 *
 * A check that can't finish is returned as `incomplete`, with what stopped it,
 * and writes no marker, so it runs again at the next use. The caller refuses
 * the task then: another account can make a check fail, so a failed check
 * must never let a task through. It never rejects.
 *
 * On POSIX this is the one-time pass's walk (`runOncePass`), which also cuts
 * the hard links another account may hold: such a file that the group or
 * others can read gets its own inode, without those bits
 * (`rewriteAsSingleName`), and its other name keeps its mode.
 * It also leaves only the owner's bits on `dir` and on every folder below it
 * that has group or other bits, through the descriptor it lists each one by,
 * before it reads what is inside (`closeFolder`). A descriptor another account opened to one of those
 * folders while the folder above was open survives the pin, and the kernel
 * checks the folder's own mode at each create or lookup through it, so a
 * closed folder admits no new entry through that descriptor.
 * A folder of the user's that the walk can't open is refused as `unlistable`:
 * the walk can't tell what is inside it. Where the filesystem records no
 * owner, the walk compares no owner and passes over a folder it can't open,
 * and still makes its cuts.
 *
 * On Windows Node lists every entry, which reaches paths past Windows' 260
 * characters (`listTreeOnWindows`), and one PowerShell run reads every owner
 * (`readWindowsOwners`), with a time limit that grows with the number of
 * entries. That read also shows each entry's own list, and a grant to another
 * account placed on an entry is removed from it (`removeGrantsToOthers`); an
 * entry whose list can't be changed is refused as `access-list`, unless
 * SYSTEM or Administrators own it and Windows won't let the user change it,
 * which is passed over with a warning. A link is
 * refused, since Get-Acl would read its target's owner.
 * That includes a junction that leads to a volume name, which Node's lstat
 * follows as a folder. An entry another account owns is refused too, and so is
 * one whose owner Windows won't show the user, as possibly another account's.
 * An entry on another volume has its owner read too, and is never entered.
 * Where the volume records no owner, only the links the listing finds are
 * refused, and an entry the user may not list or read is passed over. Windows
 * checks access only when a handle is
 * opened, so a handle another account opened to `dir` or a folder below it
 * while the folder above was open keeps its right to add entries after the
 * owner-only list. What it adds after the check is not checked.
 */
export async function checkPrivateTreeOnce(
  dir: string,
  { platform = process.platform, ownershipRecorded = true, closedThisRun = false, markerOwners = NOTHING_READ }: PrivateTreeOptions = {},
): Promise<OncePassResult> {
  if (platform !== 'win32') return runOncePass(dir, PRIVATE_TREE_CHECK, { ignoreMarker: closedThisRun, compareOwners: ownershipRecorded, platform });
  const incomplete = (failure: CheckFailure, err: unknown): OncePassResult => {
    diagnostic(LOGGER, 'WARNING', PRIVATE_TREE_CHECK.incompleteEvent, '[private-files] could not check every entry below a private folder; the check runs again at the next use', { count: 1 }, err);
    return { kind: 'incomplete', changed: 0, failures: 1, failure };
  };
  try {
    fs.statSync(dir);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'skipped', reason: 'missing' };
    return incomplete({ kind: 'entry', entry: dir, code: errorCode(err) ?? null }, err);
  }
  const marker: WindowsMarker = closedThisRun ? { kind: 'absent' } : await windowsMarker(privateTreeMarkers(dir), markerOwners, ownershipRecorded);
  if (marker.kind === 'counts') return { kind: 'already-tightened' };
  if (marker.kind === 'refused') return marker;
  const listing = await listTreeOnWindows(dir, ownershipRecorded);
  if (listing.kind === 'refused') return { kind: 'refused', refusal: listing.refusal, entry: listing.entry };
  if (listing.kind === 'failed') return incomplete(listing.failure, listing.err);
  if (ownershipRecorded && listing.entries.length > 0) {
    let owners: WindowsSecurity;
    try {
      owners = await readWindowsOwners(listing.entries);
    } catch (err) {
      return incomplete({ kind: 'owners', timedOut: ranOutOfTime(err) }, err);
    }
    const refused = firstRefused(listing.entries, verdictsOf(owners));
    if (refused !== null) return { kind: 'refused', ...refused };
    const unchanged = await removeGrantsToOthers(listing.entries.filter((entry) => owners.grantingOthers.has(entry)), listing.entries, owners);
    if (unchanged !== null) return { kind: 'refused', refusal: 'access-list', entry: unchanged.entry };
  }
  try {
    // Every entry has just been checked, any file at a marker name included.
    await writeMarker(dir, PRIVATE_TREE_CHECK.marker, WINDOWS_MARKER);
  } catch (err) {
    return incomplete({ kind: 'marker', code: errorCode(err) ?? null }, err);
  }
  return { kind: 'tightened', changed: 0, skipped: 0 };
}

/* Every entry below a folder, or the first entry the listing refuses, or what
 * kept the listing from finishing. With `collect`, the listing refuses
 * nothing: `unchecked` holds each link it did not enter and each entry Node
 * can't reach, with the refusal it would have given, and `onAnotherVolume` the
 * entries it listed on another volume. */
type TreeListing =
  | { kind: 'listed'; entries: string[]; unchecked: RefusedEntry[]; onAnotherVolume: ReadonlySet<string> }
  | ({ kind: 'refused' } & RefusedEntry)
  | { kind: 'failed'; failure: Extract<CheckFailure, { kind: 'entry' }>; err: unknown };

/* `notEntered`: whether a folder is one the listing lists and does not enter.
 * `collect`: the Windows home walk's listing, which keeps going past what it
 * would refuse (`TreeListing`). */
interface TreeListingOptions {
  notEntered?: (folder: string) => boolean;
  collect?: boolean;
}

/* Windows reports a denied open or listing as EPERM or EACCES. */
const deniedOnWindows = (err: unknown) => ['EPERM', 'EACCES'].includes(errorCode(err) ?? '');

/* Whether `entry` is still there: lstat reaches it, or its folder still lists
 * its name. NTFS allows a name with a lone UTF-16 surrogate, which a
 * JavaScript string holds as U+FFFD, so Node lists such a name but can't reach
 * it, and a UTF-8 list hands Get-Acl a name that isn't there. Such an entry
 * counts as there. Only an answer that says the entry or its folder is gone
 * counts as gone. */
async function stillThere(entry: string): Promise<boolean> {
  try {
    await fs.promises.lstat(entry);
    return true;
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') return true;
  }
  try {
    return (await fs.promises.readdir(path.dirname(entry))).includes(path.basename(entry));
  } catch (err) {
    return !['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '');
  }
}

/* Every entry below `dir`, listed by Node, depth first, without following a
 * link. lstat reports a symbolic link, an app execution alias and a junction
 * that leads to a drive letter path as a link: the first one is refused as
 * `link`, since Get-Acl would read its target's owner, not its own. lstat
 * follows any other junction, such as one that leads to `\??\Volume{GUID}\`,
 * as a folder. Its folder lists it as a reparse point, though, as libuv lists
 * every one, a cloud file's included. So a folder its folder lists as a
 * reparse point is entered only when its real path is where it is listed, as
 * a cloud folder's is, since such a folder holds its entries where it is. Any
 * other is refused as `link` without being entered, and one whose real path
 * Windows can't report stops the listing. The owner read refuses any junction
 * or symbolic link the listing passed (`OWNERS_SCRIPT`). Every entry the
 * listing passes goes to the owner read, one on another volume (lstat's `dev`
 * is the volume serial number) included, but no entry on another volume is
 * entered. An entry the user may not list or read is refused as
 * `owner-unreadable`, but where the volume records no owner
 * (`ownershipRecorded` false), where a denial says nothing about whose the
 * entry is, it is passed over. A name its folder still lists but Node can't
 * reach (`stillThere`) is refused as `owner-unreadable`. One removed while the
 * listing ran is left out. A folder `notEntered` picks, when given, is listed
 * itself and not entered. With `collect`, each entry it would refuse is kept
 * in `unchecked` instead, with its refusal, and not entered, and a folder the
 * user may not list is passed over: it is listed itself, so the owner read
 * judges it. */
async function listTreeOnWindows(dir: string, ownershipRecorded: boolean, { notEntered, collect = false }: TreeListingOptions = {}): Promise<TreeListing> {
  const failed = (entry: string, err: unknown): TreeListing => ({ kind: 'failed', failure: { kind: 'entry', entry, code: errorCode(err) ?? null }, err });
  let rootDevice: bigint;
  try {
    rootDevice = (await fs.promises.lstat(dir, { bigint: true })).dev;
  } catch (err) {
    return failed(dir, err);
  }
  // `dir`'s real path, read once a folder below is listed as a reparse point.
  let realRoot: string | undefined;
  const entries: string[] = [];
  const unchecked: RefusedEntry[] = [];
  const onAnotherVolume = new Set<string>();
  /* The first entry it would refuse, as `refused`, or, with `collect`, kept
   * in `unchecked` and null. */
  const refuse = (refused: RefusedEntry): TreeListing | null => {
    if (!collect) return { kind: 'refused', ...refused };
    unchecked.push(refused);
    return null;
  };
  const folders = [dir];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let listed: fs.Dirent[];
    try {
      listed = await fs.promises.readdir(folder, { withFileTypes: true });
    } catch (err) {
      if (errorCode(err) === 'ENOENT') continue;
      if (deniedOnWindows(err)) {
        if (!ownershipRecorded || (collect && folder !== dir)) continue;
        return { kind: 'refused', refusal: 'owner-unreadable', entry: folder };
      }
      return failed(folder, err);
    }
    for (const listing of listed) {
      const entry = path.join(folder, listing.name);
      let seen: fs.BigIntStats;
      try {
        seen = await fs.promises.lstat(entry, { bigint: true });
      } catch (err) {
        const missing = errorCode(err) === 'ENOENT';
        if (missing && !(await stillThere(entry))) continue;
        if (deniedOnWindows(err) && !ownershipRecorded) continue;
        if (missing || deniedOnWindows(err)) {
          const refused = refuse({ refusal: 'owner-unreadable', entry });
          if (refused !== null) return refused;
          continue;
        }
        return failed(entry, err);
      }
      if (seen.isSymbolicLink()) {
        const refused = refuse({ refusal: 'link', entry });
        if (refused !== null) return refused;
        continue;
      }
      if (seen.isDirectory() && listing.isSymbolicLink()) {
        try {
          realRoot ??= await fs.promises.realpath(path.toNamespacedPath(dir));
        } catch (err) {
          return failed(dir, err);
        }
        let real: string;
        try {
          real = await fs.promises.realpath(path.toNamespacedPath(entry));
        } catch (err) {
          return failed(entry, err);
        }
        if (real !== path.join(realRoot, path.relative(dir, entry))) {
          const refused = refuse({ refusal: 'link', entry });
          if (refused !== null) return refused;
          continue;
        }
      }
      entries.push(entry);
      if (seen.dev !== rootDevice) onAnotherVolume.add(entry);
      else if (seen.isDirectory() && !(notEntered?.(entry) ?? false)) folders.push(entry);
    }
  }
  return { kind: 'listed', entries, unchecked, onAnotherVolume };
}

/* Give a file that has a second name its own inode: its data goes to a new
 * file beside it, which is renamed over the name. The new file gets `mode`,
 * by default the owner's bits, with read and write added, and no group or
 * other bits, `(mode & 0o700) | 0o600`, as anton's own cut gives it, so an
 * executable stays runnable. Its other name keeps the old inode and its mode,
 * and nothing this user writes reaches it again. A file its owner can't read
 * can't be copied, and throws. */
function rewriteAsSingleName(entry: string, seen: fs.BigIntStats, mode?: number): void {
  const temporary = `${entry}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  throwIfPastPathMax(path.dirname(temporary), path.basename(temporary));
  const source = fs.openSync(entry, openNoFollowFlags(0));
  let created = false;
  try {
    const opened = fs.fstatSync(source, { bigint: true });
    if (opened.dev !== seen.dev || opened.ino !== seen.ino) throw new ChangedWhileChecked(entry);
    const target = fs.openSync(temporary, 'wx', mode ?? (Number(opened.mode) & OWNER_BITS) | OWNER_READ_WRITE);
    created = true;
    try {
      const chunk = Buffer.allocUnsafe(64 * 1024);
      let count: number;
      while ((count = fs.readSync(source, chunk, 0, chunk.length, null)) > 0) {
        let written = 0;
        while (written < count) {
          const progress = fs.writeSync(target, chunk, written, count - written);
          if (progress === 0) throw new Error(`Could not finish copying ${entry}`);
          written += progress;
        }
      }
    } finally {
      fs.closeSync(target);
    }
    fs.renameSync(temporary, entry);
    created = false;
  } finally {
    fs.closeSync(source);
    if (created) fs.rmSync(temporary, { force: true });
  }
}

/* `rewriteAsSingleName` for the one-time passes, which run on the main
 * process's event loop while the window and the sidecar's start go on: the
 * same identity recheck of the opened file against `seen`, the same temp
 * name, mode and cleanup, with the copy through a FileHandle read and write
 * loop, so other work runs between its 64 KiB chunks. uv's cache hard-links a
 * whole tool environment into the home's `uv`, so the first pass after an
 * upgrade can copy hundreds of megabytes. The synchronous form stays for
 * the readers that must answer at once (`tightenLegacyHome`,
 * `rewroteSharedEnv`). */
async function rewriteAsSingleNameAsync(entry: string, seen: fs.BigIntStats, mode?: number): Promise<void> {
  const temporary = `${entry}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  throwIfPastPathMax(path.dirname(temporary), path.basename(temporary));
  const source = await fs.promises.open(entry, openNoFollowFlags(0));
  let created = false;
  try {
    const opened = await source.stat({ bigint: true });
    if (opened.dev !== seen.dev || opened.ino !== seen.ino) throw new ChangedWhileChecked(entry);
    const target = await fs.promises.open(temporary, 'wx', mode ?? (Number(opened.mode) & OWNER_BITS) | OWNER_READ_WRITE);
    created = true;
    try {
      const chunk = Buffer.allocUnsafe(64 * 1024);
      for (let read = await source.read(chunk, 0, chunk.length, null); read.bytesRead > 0; read = await source.read(chunk, 0, chunk.length, null)) {
        let written = 0;
        while (written < read.bytesRead) {
          const { bytesWritten } = await target.write(chunk, written, read.bytesRead - written);
          if (bytesWritten === 0) throw new Error(`Could not finish copying ${entry}`);
          written += bytesWritten;
        }
      }
    } finally {
      await target.close();
    }
    await fs.promises.rename(temporary, entry);
    created = false;
  } finally {
    await source.close();
    if (created) await fs.promises.rm(temporary, { force: true });
  }
}

/**
 * Check the entries `names` inside a private folder that may predate it,
 * before anything reads or writes them. Another account could have made them
 * while the folder was open to it.
 *
 * - An entry another account owns is refused.
 * - A link is used only when the link and what it resolves to are both this
 *   user's, so a user's own link keeps working; any other link is refused as
 *   `foreign-link`. On Windows, where reading a link's own owner would follow
 *   it, every link is refused, the user's own included, as `link`.
 * - A file with a second name another account may hold gets its own inode
 *   (`rewriteAsSingleName`), unless the link can only be the user's own
 *   (`isOwnHardLink`).
 *
 * - On Linux, the top of a FUSE mount another account made at or below an
 *   entry, as an older build's group-writable `tasks` let one make, is
 *   refused as that account's (`othersFuseBelow`), before any lookup there,
 *   whatever its daemon would answer: a task's checkout written there would
 *   go to that daemon, which could then serve settings whose hooks Claude
 *   Code runs as the user. So is such a top below an entry by the entry's
 *   names compared with the table's a name at a time (`othersTopsUnder`),
 *   whatever spelling the table gives it, and, where the
 *   folder holds such a top as one of its entries, such a top at a name a
 *   lookup of the entry's name may reach, by the start gate's listing rule
 *   (`topNameMayReach`): where the folder's listing doesn't show the entry's
 *   name or the top's own name byte for byte, as for `tasks.` or a case
 *   variant, or before Cowork makes the entry, or where it can't be listed.
 *   A mount table that can't be read refuses the folder too
 *   (`mount-table-unread`).
 *
 * Where the folder's filesystem records no owner (`ownershipRecorded` false),
 * every entry reports the same foreign owner, so the owner comparisons are
 * skipped. On Windows the owners are compared by SID in
 * `restrictToOwnerOnWindows`, which runs first.
 */
export async function checkPrivateEntries(
  dir: string,
  names: readonly string[],
  { platform = process.platform, ownershipRecorded = true }: PlatformOption & { ownershipRecorded?: boolean } = {},
): Promise<void> {
  let mounted: OthersFuseFound | null;
  try {
    mounted = othersFuseBelow(dir, names, platform);
  } catch (err) {
    throw err instanceof MountTableUnread ? err.refusalOf(dir) : err;
  }
  if (mounted !== null) throw othersFuseTopRefusal(mounted);
  const compareOwners = platform !== 'win32' && ownershipRecorded;
  const uid = compareOwners ? BigInt(currentUid()) : 0n;
  const hardLinksProtected = await hardLinksAreProtected();
  for (const name of names) {
    const entry = path.join(dir, name);
    let seen: fs.BigIntStats;
    try {
      seen = fs.lstatSync(entry, { bigint: true });
    } catch (err) {
      if (errorCode(err) === 'ENOENT') continue;
      throw err;
    }
    if (seen.isSymbolicLink()) {
      if (platform === 'win32') throw new PrivateFolderError('link', entry);
      if (!compareOwners) continue;
      let target: fs.BigIntStats;
      try {
        target = fs.statSync(entry, { bigint: true });
      } catch (err) {
        throw new PrivateFolderError('foreign-link', entry, { cause: err });
      }
      if (seen.uid !== uid || target.uid !== uid) throw new PrivateFolderError('foreign-link', entry);
      continue;
    }
    if (compareOwners && seen.uid !== uid) throw new PrivateFolderError('another-owner', entry);
    if (isForeignHardLinkCandidate(seen, hardLinksProtected)) rewriteAsSingleName(entry, seen);
  }
}

/* What Claude Code loads from the folder it starts in, and runs or follows as
 * the user: the project's settings, hooks, commands, agents and skills below
 * `.claude`, and its MCP servers in `.mcp.json`. */
const CLAUDE_CODE_PROJECT_CONFIG = ['.claude', '.mcp.json'];

/* Claude Code's own checkouts, which `claude --worktree` makes, each a whole
 * repository. Claude Code started at a checkout's root loads nothing below
 * this folder, so the check looks at the folder itself and does not enter it. */
const CLAUDE_CODE_WORKTREES = path.join('.claude', 'worktrees');

/** Whether a task's checkout is there to reuse (`checkTaskCheckout`). */
export type TaskCheckout = 'absent' | 'reusable';

/** What the caller knows about the folder `checkTaskCheckout` checks.
 *  `ownershipRecorded`: false on a filesystem that records no owner.
 *  `projectItself`: the project, which Claude Code starts in when git can't
 *  make a checkout, rather than a checkout below `.claude-mindshub`. */
export interface TaskCheckoutOptions extends PlatformOption {
  ownershipRecorded?: boolean;
  projectItself?: boolean;
}

/* Whether the missing target of the link at `link` would sit inside `folder`,
 * a real path: the deepest part of the target that exists is a real folder,
 * not a link, whose real path, with the missing names below it, lies inside
 * `folder`. False whenever that can't be told. */
async function missingTargetInside(folder: string, link: string): Promise<boolean> {
  try {
    let target = path.resolve(await fs.promises.realpath(path.dirname(link)), await fs.promises.readlink(link));
    const missing: string[] = [];
    for (;;) {
      try {
        await fs.promises.lstat(target);
      } catch (err) {
        if (!['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) return false;
        missing.unshift(path.basename(target));
        const above = path.dirname(target);
        if (above === target) return false;
        target = above;
        continue;
      }
      // The target itself is there, as a link that leads nowhere.
      if (missing.length === 0) return false;
      // Through every link on the way to it, wherever that leads.
      const relative = path.relative(folder, path.join(await fs.promises.realpath(target), ...missing));
      return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    }
  } catch {
    return false;
  }
}

/**
 * Check the checkout an earlier task made at `checkout`, before Claude Code
 * starts in it again. Cowork marks the checkout trusted, so Claude Code runs
 * the hooks and MCP servers its settings there name, as the user, with no
 * prompt. An older build could leave the folders above it open to other
 * accounts, and another account could then have put its own checkout there,
 * or its own settings in the user's.
 *
 * - The checkout must be a real folder, not a link, that the user owns.
 * - `.claude`, every entry below it, and `.mcp.json` must be the user's. A
 *   link among them must be the user's and resolve to an entry of the user's.
 *   A link that resolves to a folder is walked through, as Claude Code reads
 *   through it, so every name below `.claude` is checked; a folder already
 *   walked is not walked again, which ends a loop of links.
 *   `.claude/worktrees` is checked itself, and not entered
 *   (`CLAUDE_CODE_WORKTREES`).
 * - A link of the user's that points at nothing is used when what it points
 *   at would sit inside the checkout, as a link to a file git ignores does:
 *   no other account can make an entry there, below the private
 *   `.claude-mindshub`. Any other is refused as `dangling-link`, and so is
 *   every such link in the project itself (`projectItself`), where another
 *   account that can write the project could make what it points at.
 * - On POSIX, each folder the check enters whose real path is inside the
 *   checkout, `.claude` included, keeps only its owner's bits
 *   (`mode & 0o700`), set through the descriptor it lists the folder by,
 *   before it lists it, as the check below `config` closes its folders
 *   (`closeFolder`). A `0775` folder an older build left under a umask of 002
 *   then admits no new entry, even through a descriptor another account opened
 *   in it while it was open. A mode the filesystem refuses
 *   (MODES_NOT_KEPT_CODES), or one it reports as set but doesn't keep, is a
 *   warning; any other chmod error stops the check. A folder outside the
 *   checkout that a link of the user's reaches keeps its mode, since the user
 *   may share it on purpose, so one the group or others can write is refused
 *   as `writable-outside-checkout`. The project itself is the user's
 *   repository, which a team may share, so the check changes and judges no
 *   mode there.
 * - On POSIX, a regular file among them with a second name another account
 *   may have made (`isForeignHardLinkCandidate`) gets its own inode
 *   (`rewriteAsSingleName`), so nothing that account writes through its own
 *   name later reaches what Claude Code loads. A file reached through a link
 *   gets it at its real path only inside the managed checkout. A shared file
 *   outside that checkout or in the project itself is refused and left intact.
 *
 * Any other entry is refused with a `PrivateFolderError` that names it. On
 * Windows the owners are judged as everywhere else (`isAcceptedOwner`), and
 * every link is refused, as below `config` (`listTreeOnWindows`); a second
 * name there shares the file's own access list, which the owner-only list
 * above closes, and a grant to another account placed on an entry in a
 * managed checkout is removed (`removeGrantsToOthers`). Where the filesystem
 * records no owner (`ownershipRecorded` false), no owner is compared, and on
 * Windows only links are refused. A check that can't look at every entry
 * throws `CheckIncomplete`. Resolves to `absent` when nothing is at
 * `checkout`, so the caller makes a new one.
 */
export async function checkTaskCheckout(
  checkout: string,
  { platform = process.platform, ownershipRecorded = true, projectItself = false }: TaskCheckoutOptions = {},
): Promise<TaskCheckout> {
  if (platform === 'win32') return checkTaskCheckoutOnWindows(checkout, ownershipRecorded, projectItself);
  const uid = BigInt(currentUid());
  const hardLinksProtected = await hardLinksAreProtected();
  const theirs = (seen: fs.BigIntStats) => ownershipRecorded && seen.uid !== uid;
  const incomplete = (entry: string, err: unknown) => new CheckIncomplete(checkout, { kind: 'entry', entry, code: errorCode(err) ?? null }, { cause: err });
  const lstat = async (entry: string) => {
    try {
      return await fs.promises.lstat(entry, { bigint: true });
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return undefined;
      throw incomplete(entry, err);
    }
  };
  const notEntered = path.join(checkout, CLAUDE_CODE_WORKTREES);
  let realCheckout: string | undefined;
  // Each folder walked, by device and inode, whatever name reached it.
  const walked = new Set<string>();
  /* Leaves only the owner's bits on the folder open at `handle`, at `real`
   * inside the checkout, warning where the filesystem keeps no modes
   * (`modesNotKept`). A folder outside the checkout keeps its mode, and is
   * refused when others can write it. */
  const closeCheckoutFolder = async (handle: fs.promises.FileHandle, dir: string, real: string, seen: fs.BigIntStats) => {
    const mode = Number(seen.mode) & MODE_BITS;
    if (projectItself || (mode & GROUP_AND_OTHER) === 0) return;
    realCheckout ??= await fs.promises.realpath(checkout);
    const relative = path.relative(realCheckout, real);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      if (ownershipRecorded && (mode & GROUP_AND_OTHER_WRITE) !== 0) throw new PrivateFolderError('writable-outside-checkout', dir);
      return;
    }
    const wanted = mode & OWNER_BITS;
    try {
      await handle.chmod(wanted);
    } catch (err) {
      if (!modesNotKept(err)) throw incomplete(dir, chmodRefused(dir, err));
      warnModesNotKept(dir, errorCode(err)!);
      return;
    }
    if ((Number((await handle.stat({ bigint: true })).mode) & MODE_BITS) !== wanted) warnModesNotKept(dir, 'mode_not_kept');
  };
  /* Asynchronous, so a large `.claude` never blocks the main process while
   * it is walked. The folder is opened, without following a link, at the real
   * path of the name that reached it, and must be the folder that name showed. */
  const enter = async (dir: string, folder: fs.BigIntStats) => {
    const identity = `${folder.dev}:${folder.ino}`;
    if (dir === notEntered || walked.has(identity)) return;
    walked.add(identity);
    let names: string[];
    let handle: fs.promises.FileHandle;
    let real: string;
    try {
      real = await fs.promises.realpath(dir);
      handle = await fs.promises.open(real, openNoFollowFlags(fs.constants.O_DIRECTORY));
    } catch (err) {
      if (errorCode(err) === 'EACCES') throw new PrivateFolderError('unlistable', dir, { cause: err });
      throw incomplete(dir, err);
    }
    try {
      const opened = await handle.stat({ bigint: true });
      if (opened.dev !== folder.dev || opened.ino !== folder.ino) throw new ChangedWhileChecked(dir);
      await closeCheckoutFolder(handle, dir, real, opened);
      try {
        names = await fs.promises.readdir(openDirectoryPath(handle.fd, real));
      } catch (err) {
        if (errorCode(err) === 'EACCES') throw new PrivateFolderError('unlistable', dir, { cause: err });
        throw incomplete(dir, err);
      }
    } finally {
      await handle.close();
    }
    for (const name of names) await visit(path.join(dir, name));
  };
  const cutSecondName = async (entry: string, seen: fs.BigIntStats) => {
    if (!isForeignHardLinkCandidate(seen, hardLinksProtected)) return;
    const real = await fs.promises.realpath(entry);
    realCheckout ??= await fs.promises.realpath(checkout);
    const relative = path.relative(realCheckout, real);
    if (projectItself || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new PrivateFolderError('shared-settings-file', entry);
    }
    rewriteAsSingleName(real, seen);
  };
  const visit = async (entry: string): Promise<void> => {
    const seen = await lstat(entry);
    if (seen === undefined) return;
    if (!seen.isSymbolicLink()) {
      if (theirs(seen)) throw new PrivateFolderError('another-owner', entry);
      if (seen.isDirectory()) await enter(entry, seen);
      else await cutSecondName(entry, seen);
      return;
    }
    let target: fs.BigIntStats;
    try {
      target = await fs.promises.stat(entry, { bigint: true });
    } catch (err) {
      if (theirs(seen) || !['ENOENT', 'ENOTDIR'].includes(errorCode(err) ?? '')) throw new PrivateFolderError('foreign-link', entry, { cause: err });
      realCheckout ??= await fs.promises.realpath(checkout);
      if (!projectItself && (await missingTargetInside(realCheckout, entry))) return;
      throw new PrivateFolderError('dangling-link', entry, { cause: err });
    }
    if (theirs(seen) || theirs(target)) throw new PrivateFolderError('foreign-link', entry);
    if (target.isDirectory()) await enter(entry, target);
    else if (target.isFile()) await cutSecondName(entry, target);
  };
  const top = await lstat(checkout);
  if (top === undefined) return 'absent';
  if (top.isSymbolicLink()) throw new PrivateFolderError('link', checkout);
  if (theirs(top)) throw new PrivateFolderError('another-owner', checkout);
  if (!top.isDirectory()) throw new PrivateFolderError('not-a-folder', checkout);
  for (const name of CLAUDE_CODE_PROJECT_CONFIG) await visit(path.join(checkout, name));
  return 'reusable';
}

/* The Windows form of `checkTaskCheckout`: Node lists the entries, without
 * following a link or a junction, and one owner read judges them all. That
 * read also shows each entry's own list, and in a managed checkout a grant to
 * another account placed on one of them is removed (`removeGrantsToOthers`),
 * or the entry is refused as `access-list`. In the project itself, the user's
 * repository, which a team may share, no list changes. */
async function checkTaskCheckoutOnWindows(checkout: string, ownershipRecorded: boolean, projectItself: boolean): Promise<TaskCheckout> {
  // No task has made the folder that holds the checkouts yet.
  if (fs.lstatSync(path.dirname(checkout), { throwIfNoEntry: false }) === undefined) return 'absent';
  const [present] = await presentEntries(path.dirname(checkout), [path.basename(checkout)]);
  if (present === undefined) return 'absent';
  if (!fs.lstatSync(checkout).isDirectory()) throw new PrivateFolderError('not-a-folder', checkout);
  const entries = [checkout, ...(await presentEntries(checkout, CLAUDE_CODE_PROJECT_CONFIG))];
  const claude = path.join(checkout, '.claude');
  if (entries.includes(claude) && fs.lstatSync(claude).isDirectory()) {
    const worktrees = path.join(checkout, CLAUDE_CODE_WORKTREES);
    const listing = await listTreeOnWindows(claude, ownershipRecorded, { notEntered: (folder) => folder === worktrees });
    if (listing.kind === 'refused') throw new PrivateFolderError(listing.refusal, listing.entry);
    if (listing.kind === 'failed') throw new CheckIncomplete(checkout, listing.failure, { cause: listing.err });
    entries.push(...listing.entries);
  }
  if (!ownershipRecorded) return 'reusable';
  let owners: WindowsSecurity;
  try {
    owners = await readWindowsOwners(entries);
  } catch (err) {
    throw new CheckIncomplete(checkout, { kind: 'owners', timedOut: ranOutOfTime(err) }, { cause: err });
  }
  const refused = firstRefused(entries, verdictsOf(owners));
  if (refused !== null) throw new PrivateFolderError(refused.refusal, refused.entry);
  if (projectItself) return 'reusable';
  const unchanged = await removeGrantsToOthers(entries.filter((entry) => owners.grantingOthers.has(entry)), entries, owners);
  if (unchanged !== null) throw new PrivateFolderError('access-list', unchanged.entry, { cause: unchanged.err });
  return 'reusable';
}

/* A Windows tool by its full path in System32. libuv looks in the current
 * folder before PATH, so a copy planted there must never run instead. */
function system32(...parts: string[]): string {
  return path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...parts);
}

const icaclsPath = () => system32('icacls.exe');
const powershellPath = () => system32('WindowsPowerShell', 'v1.0', 'powershell.exe');
const whoamiPath = () => system32('whoami.exe');

function runIcacls(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(icaclsPath(), args, { windowsHide: true, timeout: 30_000, killSignal: 'SIGKILL' }, (err) => (err ? reject(err) : resolve()));
  });
}

interface PowerShellLimits {
  timeoutMs: number;
  maxBuffer: number;
}

const POWERSHELL_LIMITS: PowerShellLimits = { timeoutMs: 30_000, maxBuffer: 1024 * 1024 };

/* Windows PowerShell with `env` added, reading `script`. The values travel in
 * the environment, never in the command. Windows PowerShell can't load its own
 * modules, Get-Acl's among them, under PowerShell 7's module path, which a
 * pwsh parent passes down, so that variable is left out.
 *
 * Every script Cowork runs on a task's path is one Constrained Language mode
 * allows, the mode WDAC and AppLocker put PowerShell in: cmdlets, operators
 * and property reads, with no method call, New-Object, Add-Type or type
 * literal. The volume and DACL fallbacks after an icacls failure require
 * Full Language. Both refuse to run when the required access is unavailable. */
function runPowerShell(script: string, env: Record<string, string>, { timeoutMs, maxBuffer }: PowerShellLimits = POWERSHELL_LIMITS): Promise<string> {
  const run = powerShellRun(script, env);
  return new Promise((resolve, reject) => {
    execFile(powershellPath(), run.args, { windowsHide: true, timeout: timeoutMs, maxBuffer, env: run.env }, (err, stdout) => (err ? reject(err) : resolve(String(stdout ?? ''))));
  });
}

/** Publish the completed file under its existing basename in its parent staging
 * directory's parent. Both locations share a filesystem, so this is a move.
 * Node's rename replaces an existing file; these system moves preserve it. */
export async function publishStagedFile(file: string, { platform = process.platform }: PlatformOption = {}): Promise<void> {
  const destination = path.dirname(path.dirname(file));
  if (platform === 'win32') {
    try {
      await runPowerShell(
        'Move-Item -LiteralPath $env:COWORK_STAGED_FILE -Destination $env:COWORK_IMPORT_DIR -ErrorAction Stop',
        { COWORK_STAGED_FILE: file, COWORK_IMPORT_DIR: destination },
      );
    } catch (err) {
      // Move-Item reports an error when another writer already created the destination.
      if (!fs.lstatSync(path.join(destination, path.basename(file)), { throwIfNoEntry: false })) throw err;
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    execFile('/bin/mv', ['-n', file, destination], (err) => err ? reject(err) : resolve());
  });
}

/* `runPowerShell`, blocking until PowerShell exits, for a reader that must
 * answer at once (`readWindowsOwnersSync`). */
function runPowerShellSync(script: string, env: Record<string, string>, { timeoutMs, maxBuffer }: PowerShellLimits): string {
  const run = powerShellRun(script, env);
  return String(execFileSync(powershellPath(), run.args, { windowsHide: true, timeout: timeoutMs, maxBuffer, env: run.env, encoding: 'utf8' }) ?? '');
}

/* PowerShell's arguments and environment for `script`, as `runPowerShell`
 * describes them. */
function powerShellRun(script: string, env: Record<string, string>): { args: string[]; env: NodeJS.ProcessEnv } {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'));
  return { args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], env: { ...inherited, ...env } };
}

/* Whether `runPowerShell` rejected because PowerShell ran past its timeout.
 * execFile sets `killed` only on a child it killed itself, and it kills one
 * only at the timeout: past maxBuffer it rejects with another error, which
 * leaves `killed` unset. */
function ranOutOfTime(err: unknown): boolean {
  return (err as { killed?: unknown } | null)?.killed === true;
}

const SID = /^S-1-\d+(?:-\d+)+$/;
const SYSTEM_SID = 'S-1-5-18';
const ADMINISTRATORS_SID = 'S-1-5-32-544';
const EVERYONE_SID = 'S-1-1-0';
/* OWNER RIGHTS: whoever owns the entry whose list names it. */
const OWNER_RIGHTS_SID = 'S-1-3-4';

/* whoami prints the SID of its own token, which it inherits from Cowork, so
 * this reads the process token. It runs by its full System32 path, so a copy
 * planted in the current folder never answers. Its one line is
 * `"<domain>\<name>","<SID>"`; anything else rejects. */
async function readUserSid(): Promise<string> {
  const sid = await new Promise<string>((resolve, reject) => {
    execFile(whoamiPath(), WHOAMI_ARGS, { windowsHide: true, timeout: POWERSHELL_LIMITS.timeoutMs }, (err, stdout) => {
      if (err) return reject(err);
      try {
        resolve(sidOfWhoami(String(stdout ?? '')));
      } catch (refused) {
        reject(refused);
      }
    });
  });
  if (machineAccountDomain === undefined && hasLocalAlias(sid)) machineAccountDomain = accountDomainOf(await runPowerShell(MACHINE_DOMAIN_SCRIPT, {}).catch(() => ''));
  return sid;
}

/* `readUserSid`, blocking until whoami exits. */
function readUserSidSync(): string {
  const sid = sidOfWhoami(String(execFileSync(whoamiPath(), WHOAMI_ARGS, { windowsHide: true, timeout: POWERSHELL_LIMITS.timeoutMs, encoding: 'utf8' }) ?? ''));
  if (machineAccountDomain === undefined && hasLocalAlias(sid)) {
    let answer = '';
    try {
      answer = runPowerShellSync(MACHINE_DOMAIN_SCRIPT, {}, POWERSHELL_LIMITS);
    } catch {
      /* Not read: the aliases then name no one but other accounts. */
    }
    machineAccountDomain = accountDomainOf(answer);
  }
  return sid;
}

/* The account domain of this computer's own accounts, as the SID of one of
 * them shows it without its last part, read once, and only for a user whose
 * SID SDDL could write as `LA` or `LG` (`sddlForms`): null when it could not
 * be read, undefined until it is asked for. */
let machineAccountDomain: string | null | undefined;

/* Prints the SID of one of this computer's own accounts without its RID, or
 * nothing. Each step is a cmdlet, an operator or a property read, which
 * Constrained Language mode allows. */
const MACHINE_DOMAIN_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$account = Get-CimInstance -ClassName Win32_UserAccount -Filter \"LocalAccount=True AND SID LIKE 'S-1-5-21-%'\" | Select-Object -First 1",
  "if ($null -ne $account) { $account.SID -replace '-\\d+$', '' }",
].join('\n');

/* The account domain in the machine domain script's answer, or null. */
function accountDomainOf(answer: string): string | null {
  const domain = answer.trim();
  return /^S-1-5-21(?:-\d+){3}$/.test(domain) ? domain : null;
}

/* Whether SDDL could write `sid` by an alias: RID 500 as `LA` and RID 501 as
 * `LG`, the built-in Administrator and Guest of an account domain. */
function hasLocalAlias(sid: string): boolean {
  return sid.startsWith('S-1-5-21-') && /-50[01]$/.test(sid);
}

const WHOAMI_ARGS = ['/user', '/fo', 'csv', '/nh'];

function sidOfWhoami(stdout: string): string {
  const found = /^"[^"\r\n]*","([^"\r\n]*)"$/.exec(stdout.trim());
  if (found === null || !SID.test(found[1])) throw new Error('whoami did not report the user’s SID');
  return found[1];
}

/** What Windows reported for one path's owner: its SID, or SDDL's alias for
 *  it (`ownerOfSddl`); that the path is a junction or a symbolic link
 *  (`link`), whose own owner Get-Acl can't read, since it follows the link;
 *  that the user may not read the path's security (`denied`), which Windows
 *  grants an entry's owner; that Get-Acl did not find a path Node still finds
 *  (`unreached`, `stillThere`); or that the path was removed before its owner
 *  was read (`gone`). */
export type EntryOwner = { kind: 'owner'; sid: string } | { kind: 'link' } | { kind: 'denied' } | { kind: 'unreached' } | { kind: 'gone' };

/** The account Cowork runs as, and the owner of each path asked about. */
export interface WindowsOwners {
  user: string;
  owners: EntryOwner[];
}

/** What one owner read (`readWindowsOwners`) found: the owners, and the paths
 *  among those asked about whose own list grants another account anything
 *  that a new list of the folder above would not take away
 *  (`grantingOthersOf`). */
export interface WindowsSecurity extends WindowsOwners {
  grantingOthers: ReadonlySet<string>;
  /** What the own list of each path the read reported a list for grants
   *  other accounts (`grantsOfList`). */
  lists: ReadonlyMap<string, ListGrants>;
}

/* The SIDs SDDL writes as fixed two-letter aliases, the same on every
 * computer. The user's own SID can be written `LA` or `LG` too (`sddlForms`).
 * An alias for a domain's own group, such as `DA`, is kept as it is: it names
 * an owner `isAcceptedOwner` never accepts. */
const OWNER_ALIASES: Record<string, string> = {
  WD: EVERYONE_SID,
  CO: 'S-1-3-0',
  CG: 'S-1-3-1',
  OW: OWNER_RIGHTS_SID,
  NU: 'S-1-5-2',
  IU: 'S-1-5-4',
  SU: 'S-1-5-6',
  AN: 'S-1-5-7',
  ED: 'S-1-5-9',
  PS: 'S-1-5-10',
  AU: 'S-1-5-11',
  RC: 'S-1-5-12',
  SY: SYSTEM_SID,
  LS: 'S-1-5-19',
  NS: 'S-1-5-20',
  WR: 'S-1-5-33',
  BA: ADMINISTRATORS_SID,
  BU: 'S-1-5-32-545',
  BG: 'S-1-5-32-546',
  PU: 'S-1-5-32-547',
  AO: 'S-1-5-32-548',
  SO: 'S-1-5-32-549',
  PO: 'S-1-5-32-550',
  BO: 'S-1-5-32-551',
  RE: 'S-1-5-32-552',
  RU: 'S-1-5-32-554',
  RD: 'S-1-5-32-555',
  NO: 'S-1-5-32-556',
};

/* The owner in an SDDL string's `O:` field, as a SID. Throws when there is none. */
function ownerOfSddl(sddl: string, userSid: string): string {
  const found = /^O:(S-1-\d+(?:-\d+)+|[A-Z]{2})/.exec(sddl);
  if (found === null) throw new Error('Windows reported a security descriptor without an owner');
  const token = found[1];
  if (SID.test(token)) return token;
  if (sddlForms(userSid).includes(token)) return userSid;
  return OWNER_ALIASES[token] ?? token;
}

/* One line for each path in the file $env:COWORK_PRIVATE_PATHS_FILE: `link`
 * for a junction or a symbolic link, wherever it leads; `sddl:<SDDL>`,
 * Get-Acl's security descriptor, for any other entry; `denied` for a path
 * whose security, or whose reparse point, the user may not read; `gone` for
 * one removed before it was read. Any other failure ends the run with exit
 * code 1. A Windows file name holds no line break.
 *
 * Node's lstat reports a junction as a link only when it leads to a drive
 * letter path (libuv's fs__readlink_handle). It follows one that leads to
 * `\??\Volume{GUID}\` or `\??\GLOBALROOT\`, which any account can make, and
 * Get-Acl follows every junction, so either would read the owner of what the
 * junction leads to. PowerShell's LinkType reads the reparse tag, and names
 * every junction and symbolic link. Windows PowerShell 5.1 opens the entry
 * for reading to read it, which a file the user may not read refuses, so it is
 * read only for an entry whose attributes say it is a reparse point; a refused
 * open (error 5) reads as `denied`. A cloud file or folder is a reparse point
 * with no LinkType, so its owner is read as any other entry's. Each step is a
 * cmdlet, an operator or a property read, which Constrained Language mode
 * allows. */
const OWNERS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'foreach ($p in (Get-Content -LiteralPath $env:COWORK_PRIVATE_PATHS_FILE -Encoding UTF8)) {',
  '  try {',
  '    $item = Get-Item -LiteralPath $p -Force',
  '    $kind = $null',
  "    if ($item.Attributes -match 'ReparsePoint') {",
  '      try { $kind = $item.LinkType }',
  "      catch { if ($_.Exception.InnerException.NativeErrorCode -eq 5) { 'denied'; continue } else { throw } }",
  '    }',
  "    if (@('Junction', 'SymbolicLink') -contains $kind) { 'link' }",
  "    else { 'sddl:' + (Get-Acl -LiteralPath $p).Sddl }",
  '  }',
  '  catch {',
  "    if ($_.CategoryInfo.Reason -eq 'UnauthorizedAccessException') { 'denied' }",
  "    elseif ($_.CategoryInfo.Reason -eq 'ItemNotFoundException') { 'gone' }",
  '    else { throw }',
  '  }',
  '}',
].join('\n');

/* The owner read starts Windows PowerShell and runs one Get-Acl per path. A
 * large config holds thousands of entries, so its limits grow with them. */
const OWNER_READ_MS_PER_PATH = 50;
const OWNER_READ_BYTES_PER_PATH = 4 * 1024;

/* Whether `entry` is `folder` or inside it, as Windows compares paths. */
function isInsideFolder(folder: string, entry: string): boolean {
  const relative = path.win32.relative(folder, entry);
  return relative !== '..' && !relative.startsWith('..' + path.win32.sep) && !path.win32.isAbsolute(relative);
}

/* Where Cowork makes a folder for a file a Windows tool reads back: the temp
 * folder when its real path is inside the profile, as Windows' default
 * per-user %TEMP% is, or else the profile itself, whose list admits only the
 * user, SYSTEM and Administrators. A %TEMP% such as C:\Temp inherits
 * Authenticated Users: Modify, so another account could rewrite the file
 * between Cowork's write and the read. Off Windows mkdtemp makes the folder
 * 0700, which keeps other accounts out wherever it is. */
function scratchParent(): string {
  const temp = os.tmpdir();
  if (process.platform !== 'win32') return temp;
  const profile = os.homedir();
  try {
    if (isInsideFolder(fs.realpathSync.native(profile), fs.realpathSync.native(temp))) return temp;
  } catch {
    /* A temp folder that can't be resolved is not used. */
  }
  return profile;
}

/* Win32, and the .NET Framework that Windows PowerShell 5.1 runs on, refuse a
 * path of 260 characters or more, or one whose folder part has 248 or more,
 * unless it carries `\\?\`. Only a path that long gets it (Node's
 * toNamespacedPath, which also writes a UNC path's form), so a Windows
 * PowerShell that refused the prefix would refuse only such paths. Off
 * Windows toNamespacedPath changes nothing. */
const NAMESPACED_FROM_CHARS = 248;

function ownerReadPath(entry: string): string {
  return entry.length >= NAMESPACED_FROM_CHARS ? path.toNamespacedPath(entry) : entry;
}

/* The paths travel in a file, not in a variable, which Windows caps at 32,767
 * characters. The file sits in a folder only the user can write
 * (`scratchParent`). */
async function withPathList<T>(paths: readonly string[], run: (file: string) => Promise<T>): Promise<T> {
  const folder = fs.mkdtempSync(path.join(scratchParent(), 'cowork-owners-'));
  try {
    return await run(writePathList(folder, paths));
  } finally {
    removePathList(folder);
  }
}

/* `withPathList` for a `run` that answers at once. */
function withPathListSync<T>(paths: readonly string[], run: (file: string) => T): T {
  const folder = fs.mkdtempSync(path.join(scratchParent(), 'cowork-owners-'));
  try {
    return run(writePathList(folder, paths));
  } finally {
    removePathList(folder);
  }
}

function writePathList(folder: string, paths: readonly string[]): string {
  const file = path.join(folder, 'paths.txt');
  fs.writeFileSync(file, paths.map(ownerReadPath).join('\n'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return file;
}

function removePathList(folder: string): void {
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* Only paths are left behind, in a folder only the user can open. */
  }
}

/* The owner read's limits for `count` paths. */
function ownerReadLimits(count: number): PowerShellLimits {
  return {
    timeoutMs: POWERSHELL_LIMITS.timeoutMs + count * OWNER_READ_MS_PER_PATH,
    maxBuffer: POWERSHELL_LIMITS.maxBuffer + count * OWNER_READ_BYTES_PER_PATH,
  };
}

/* What the owner read reported for one path: its owner, and what its own list
 * grants other accounts (`grantsOfList`), which only a `sddl:` line can say;
 * null for any other line. */
interface OwnerReadLine {
  owner: EntryOwner;
  grants: ListGrants | null;
}

/* The owner read's lines, one per path. A `gone` line is left as `gone` for
 * the caller to confirm. Throws on anything else. */
function ownersOfLines(stdout: string, count: number, user: string): OwnerReadLine[] {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== count) throw new Error('Windows did not report the owners');
  return lines.map((line): OwnerReadLine => {
    if (line === 'link') return { owner: { kind: 'link' }, grants: null };
    if (line === 'denied') return { owner: { kind: 'denied' }, grants: null };
    if (line === 'gone') return { owner: { kind: 'gone' }, grants: null };
    if (!line.startsWith('sddl:')) throw new Error('Windows did not report the owners');
    const sddl = line.slice('sddl:'.length);
    return { owner: { kind: 'owner', sid: ownerOfSddl(sddl, user) }, grants: grantsOfList(sddl, user) };
  });
}

/* The paths among `paths` whose own list, as the owner read's `lines` report
 * it, grants another account anything that a new list of the folder above
 * would not take away: by an entry of its own (`ListGrants.ofItsOwn`), or by
 * an entry marked inherited (`ID`) that the list of its folder, read in the
 * same run, doesn't pass down. Windows writes an entry's inherited entries
 * only from its folder's list, when the entry is made or that list is set, so
 * such an entry was written as it is by an account that could change the
 * list, or came with the entry from another folder. The `ID` mark alone
 * doesn't show where an entry came from. A folder the run didn't read is one
 * each caller has already given a list that passes down no grant to another
 * account: the owner-only folder itself, `config` or `tasks` once
 * `checkEntriesAfterList` has run, or a checkouts folder the first pass of a
 * home's walk has judged. Where a folder's list does pass such a grant down,
 * only the topmost entry that holds it changes, and Windows passes its new
 * list to every entry below it that isn't protected from its folder's list.
 * A protected list that holds such a grant counts on its own. */
function grantingOthersOf(paths: readonly string[], lines: readonly OwnerReadLine[]): Set<string> {
  const grantsAt = new Map(paths.map((entry, index) => [entry, lines[index].grants]));
  return new Set(
    paths.filter((entry, index) => {
      const grants = lines[index].grants;
      if (grants === null) return false;
      return grants.ofItsOwn || (grants.inherited && !(grantsAt.get(path.dirname(entry))?.passedDown ?? false));
    }),
  );
}

/** Who runs Cowork, who owns each of `paths`, and which of them grant another
 *  account anything by their own list, in one PowerShell run. Rejects when
 *  Windows can't say, so the caller refuses rather than guess. Get-Acl's
 *  `gone` stands only for a path Node can't find either (`stillThere`); any
 *  other is `unreached`. */
export async function readWindowsOwners(paths: readonly string[]): Promise<WindowsSecurity> {
  const user = await readUserSid();
  if (paths.length === 0) return { user, owners: [], grantingOthers: new Set(), lists: new Map() };
  const stdout = await withPathList(paths, (file) => runPowerShell(OWNERS_SCRIPT, { COWORK_PRIVATE_PATHS_FILE: file }, ownerReadLimits(paths.length)));
  const lines = ownersOfLines(stdout, paths.length, user);
  const owners = lines.map(({ owner }) => owner);
  for (const [index, owner] of owners.entries()) {
    if (owner.kind === 'gone' && (await stillThere(paths[index]))) owners[index] = { kind: 'unreached' };
  }
  const lists = new Map(paths.flatMap((entry, index): [string, ListGrants][] => {
    const grants = lines[index].grants;
    return grants === null ? [] : [[entry, grants]];
  }));
  return { user, owners, grantingOthers: grantingOthersOf(paths, lines), lists };
}

/* `readWindowsOwners`, blocking until Windows answers, for a reader that must
 * answer at once (`readOwnFileSync`). Its one caller holds each file open with
 * share mode 0, so a `gone` line stays `gone`. Throws when Windows can't say. */
function readWindowsOwnersSync(paths: readonly string[]): WindowsOwners {
  const user = readUserSidSync();
  const stdout = withPathListSync(paths, (file) => runPowerShellSync(OWNERS_SCRIPT, { COWORK_PRIVATE_PATHS_FILE: file }, ownerReadLimits(paths.length)));
  return { user, owners: ownersOfLines(stdout, paths.length, user).map(({ owner }) => owner) };
}

/* One line for each path in the file $env:COWORK_LINK_PATHS_FILE, each a
 * junction or a symbolic link: `sid:<SID>`, the owner of the link itself;
 * `denied` for one whose security the user may not read; `gone` for one
 * removed before it was read. Get-Acl, and every other path-based read .NET
 * offers, reads the owner of what a link leads to, so this asks WMI's
 * Win32_LogicalFileSecuritySetting, whose GetSecurityDescriptor reads the
 * named entry's own security, as GetFileSecurity does for a link, without
 * following it. WQL quotes the path with a backslash before each backslash
 * and quote, and takes no `\\?\`, which Get-Item needs past 260 characters:
 * a long UNC path, `\\?\UNC\server\share\...`, becomes the plain UNC path
 * `\\server\share\...` first, and only then is `\\?\` taken off any other
 * path, so a junction in a home on a network share is read by its own name.
 * Whether WMI reads a path past MAX_PATH, and reads a junction without
 * following it, only the Windows job shows.
 * Each step is a cmdlet, an operator or a property read, which Constrained
 * Language mode allows. Any other failure ends the run with exit code 1. */
const LINK_OWNERS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'foreach ($p in (Get-Content -LiteralPath $env:COWORK_LINK_PATHS_FILE -Encoding UTF8)) {',
  '  try {',
  '    $null = Get-Item -LiteralPath $p -Force',
  "    $wql = ((($p -replace '^\\\\\\\\\\?\\\\UNC\\\\', '\\\\') -replace '^\\\\\\\\\\?\\\\', '') -replace '\\\\', '\\\\') -replace \"'\", \"\\'\"",
  "    $setting = Get-CimInstance -ClassName Win32_LogicalFileSecuritySetting -Filter (\"Path='\" + $wql + \"'\")",
  "    if ($null -eq $setting) { 'gone'; continue }",
  '    $read = Invoke-CimMethod -InputObject $setting -MethodName GetSecurityDescriptor',
  "    if ($read.ReturnValue -eq 2) { 'denied' }",
  "    elseif ($read.ReturnValue -ne 0) { throw ('GetSecurityDescriptor returned ' + $read.ReturnValue) }",
  "    else { 'sid:' + $read.Descriptor.Owner.SIDString }",
  '  }',
  '  catch {',
  "    if ($_.CategoryInfo.Reason -eq 'UnauthorizedAccessException') { 'denied' }",
  "    elseif ($_.CategoryInfo.Reason -eq 'ItemNotFoundException') { 'gone' }",
  '    else { throw }',
  '  }',
  '}',
].join('\n');

/* The link owner read's lines, one per path, as `EntryOwner`s. Throws on
 * anything else. */
function linkOwnersOfLines(stdout: string, count: number): EntryOwner[] {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== count) throw new Error('Windows did not report the owners of the links');
  return lines.map((line): EntryOwner => {
    if (line === 'denied') return { kind: 'denied' };
    if (line === 'gone') return { kind: 'gone' };
    const sid = line.startsWith('sid:') ? line.slice('sid:'.length) : '';
    if (!SID.test(sid)) throw new Error('Windows did not report the owners of the links');
    return { kind: 'owner', sid };
  });
}

/** Who runs Cowork, and who owns each of `paths`, each a junction or a
 *  symbolic link, by the link's own owner, never what it leads to, in one
 *  PowerShell run (`LINK_OWNERS_SCRIPT`). Rejects when Windows can't say, so
 *  the caller refuses rather than guess. A `gone` stands only for a path Node
 *  can't find either (`stillThere`); any other is `unreached`. */
export async function readLinkOwners(paths: readonly string[]): Promise<WindowsOwners> {
  const user = await readUserSid();
  if (paths.length === 0) return { user, owners: [] };
  const stdout = await withPathList(paths, (file) => runPowerShell(LINK_OWNERS_SCRIPT, { COWORK_LINK_PATHS_FILE: file }, ownerReadLimits(paths.length)));
  const owners = linkOwnersOfLines(stdout, paths.length);
  for (const [index, owner] of owners.entries()) {
    if (owner.kind === 'gone' && (await stillThere(paths[index]))) owners[index] = { kind: 'unreached' };
  }
  return { user, owners };
}

/** Whether a folder's owner leaves it to the user: the user, Administrators or
 *  SYSTEM. An administrator can already read what such a folder holds. Any
 *  other owner keeps full control of the folder, whatever its list says. */
export function isAcceptedOwner(owner: string, userSid: string): boolean {
  return owner === userSid || owner === ADMINISTRATORS_SID || owner === SYSTEM_SID;
}

/** What an owner read found for an entry: an owner `isAcceptedOwner` accepts,
 *  another account, an owner Windows would not show the user, or a junction
 *  or symbolic link (`link`), whose own owner it could not read. Windows
 *  grants an entry's owner the read of its security unless the entry's own
 *  list takes that right away, so an entry whose owner it won't show may be
 *  another account's. */
export type OwnerVerdict = 'accepted' | 'another-owner' | 'owner-unreadable' | 'link';

const NOTHING_READ: ReadonlyMap<string, OwnerVerdict> = new Map();

/* Each owner's verdict, or `gone` for a path removed before it was read: it
 * has nothing left to protect. */
function verdictsOf({ user, owners }: WindowsOwners): (OwnerVerdict | 'gone')[] {
  return owners.map((owner) => {
    if (owner.kind === 'gone' || owner.kind === 'link') return owner.kind;
    if (owner.kind === 'denied' || owner.kind === 'unreached') return 'owner-unreadable';
    return isAcceptedOwner(owner.sid, user) ? 'accepted' : 'another-owner';
  });
}

/* The first of `paths` whose verdict refuses it. */
function firstRefused(paths: readonly string[], verdicts: readonly (OwnerVerdict | 'gone')[]): RefusedEntry | null {
  for (const [index, verdict] of verdicts.entries()) {
    if (verdict === 'another-owner' || verdict === 'owner-unreadable' || verdict === 'link') return { refusal: verdict, entry: paths[index] };
  }
  return null;
}

/* What a probe file this process makes in a folder shows: the volume records
 * the creating account as the owner, or it doesn't, or no probe could be made
 * or read. */
type OwnerProbe = 'recorded' | 'not-recorded' | 'no-probe';

/* libuv opens a file with share mode 0 on Windows when its flags carry
 * UV_FS_O_EXLOCK, 0x10000000 there, which Node does not export. While such a
 * handle is open, no one else can open the file to delete or rename it, and an
 * open that asks only to read its security, as Get-Acl's does, still
 * succeeds. The value means this only to libuv on Windows, so only Windows
 * gets it. */
const UV_FS_O_EXLOCK_ON_WINDOWS = 0x10000000;

function heldExclusively(): number {
  return process.platform === 'win32' ? UV_FS_O_EXLOCK_ON_WINDOWS : 0;
}

/* Whether `entry` still names the file open at `fd`, never following a link. */
function namesHeldFile(entry: string, fd: number): boolean {
  try {
    const held = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(entry, { bigint: true, throwIfNoEntry: false });
    return named !== undefined && named.isFile() && named.dev === held.dev && named.ino === held.ino;
  } catch {
    return false;
  }
}

/* A network share that maps no owner, such as Samba's `S-1-22-1-<uid>` SIDs or
 * a NAS's own local SIDs, reports a foreign owner for every entry, the ones
 * this process makes included. So a folder there whose owner `isAcceptedOwner`
 * refuses gets a probe (`recordsNoOwner`): a new file made in it, never
 * through a link (an exclusive create fails on any existing name), and its
 * owner read the same way.
 *
 * The owner is read by path, so the probe stays open with share mode 0 until
 * the read is done (`heldExclusively`): the account that owns the folder
 * controls its list, and could otherwise swap the probe for a file of its own
 * before the read. The path must still name the held file once the read is
 * done; when it doesn't, the read may have been of another file, and there is
 * no probe. Only a probe the path still names is removed.
 *
 * Share mode 0 does not stop every open, though. Windows checks it only for an
 * open that asks for data access, so Get-Acl can read the held probe's
 * security, and an open that asks only for WRITE_OWNER succeeds too. The
 * account that owns the folder can grant itself that right on every new file
 * through the folder's inheritable list, and then make itself the held probe's
 * owner while its owner is read. So on a local volume a probe never decides:
 * there a foreign owner is refused, unless the volume keeps no access lists at
 * all. */
async function probeOwnerOnWindows(dir: string): Promise<OwnerProbe> {
  const probe = path.join(dir, `.cowork-owner-probe-${crypto.randomBytes(6).toString('hex')}`);
  let fd: number;
  try {
    fd = fs.openSync(probe, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | heldExclusively(), 0o600);
  } catch {
    return 'no-probe';
  }
  let answer: OwnerProbe = 'no-probe';
  let held: boolean;
  try {
    try {
      const [verdict] = verdictsOf(await readWindowsOwners([probe]));
      if (verdict === 'accepted') answer = 'recorded';
      if (verdict === 'another-owner') answer = 'not-recorded';
    } catch {
      /* Windows could not say who owns the probe. */
    }
    held = namesHeldFile(probe, fd);
  } finally {
    fs.closeSync(fd);
  }
  if (!held) return 'no-probe';
  fs.rmSync(probe, { force: true });
  return answer;
}

/* Constrained Language mode refuses `VOLUME_ACLS_SCRIPT`'s Add-Type, so its
 * language mode is asked first, which a property read answers in every mode. */
const LANGUAGE_MODE_SCRIPT = '$ExecutionContext.SessionState.LanguageMode';
const LANGUAGE_MODES = new Set(['FullLanguage', 'ConstrainedLanguage', 'RestrictedLanguage', 'NoLanguage']);

/* GetVolumeInformationW's FILE_PERSISTENT_ACLS flag, on the volume
 * GetVolumePathNameW finds for the folder, so a UNC path works too. */
const VOLUME_ACLS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -Namespace CoworkPrivateFiles -Name Volume -MemberDefinition @'",
  '[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  'public static extern bool GetVolumePathNameW(string fileName, System.Text.StringBuilder volumePathName, uint bufferLength);',
  '[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  'public static extern bool GetVolumeInformationW(string rootPathName, System.Text.StringBuilder volumeNameBuffer, uint volumeNameSize, out uint volumeSerialNumber, out uint maximumComponentLength, out uint fileSystemFlags, System.Text.StringBuilder fileSystemNameBuffer, uint fileSystemNameSize);',
  "'@",
  '$root = New-Object System.Text.StringBuilder 1024',
  "if (-not [CoworkPrivateFiles.Volume]::GetVolumePathNameW($env:COWORK_PRIVATE_DIR, $root, 1024)) { throw 'GetVolumePathNameW failed' }",
  '$serial = [uint32]0',
  '$length = [uint32]0',
  '$flags = [uint32]0',
  "if (-not [CoworkPrivateFiles.Volume]::GetVolumeInformationW($root.ToString(), $null, 0, [ref]$serial, [ref]$length, [ref]$flags, $null, 0)) { throw 'GetVolumeInformationW failed' }",
  '[bool]($flags -band 0x8)',
].join('\n');

// Constrained Language can load the CIM cmdlets even when Windows
// cannot import the Storage module. Query the resolved directory itself
// to account for volumes mounted beneath a drive root.
const DIRECTORY_FILESYSTEM_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$p = $env:COWORK_PRIVATE_DIR',
  "  $wql = ((($p -replace '^\\\\\\\\\\?\\\\UNC\\\\', '\\\\') -replace '^\\\\\\\\\\?\\\\', '') -replace '\\\\', '\\\\') -replace \"'\", \"\\'\"",
  "Get-CimInstance -ClassName Win32_Directory -Filter (\"Name='\" + $wql + \"'\") | Select-Object -ExpandProperty FSName",
].join('\n');

/** Whether the volume that holds `dir` keeps access lists. FAT, exFAT and some
 *  shares keep none. Full Language reads the volume flag directly. In other
 *  modes Win32_Directory identifies known filesystems. An unknown result there
 *  raises the `constrained-language` refusal. */
export async function volumeKeepsAccessLists(dir: string): Promise<boolean> {
  const mode = (await runPowerShell(LANGUAGE_MODE_SCRIPT, {})).trim();
  if (!LANGUAGE_MODES.has(mode)) throw new Error('Windows did not report the PowerShell language mode');
  if (mode !== 'FullLanguage') {
    try {
      const real = await fs.promises.realpath(dir);
      const fileSystem = (await runPowerShell(DIRECTORY_FILESYSTEM_SCRIPT, { COWORK_PRIVATE_DIR: real })).trim();
      if (/^(?:FAT|FAT16|FAT32|exFAT)$/i.test(fileSystem)) return false;
      if (/^(?:NTFS|ReFS)$/i.test(fileSystem)) return true;
    } catch (cause) {
      throw new PrivateFolderError('constrained-language', dir, { cause });
    }
    throw new PrivateFolderError('constrained-language', dir);
  }
  const answer = (await runPowerShell(VOLUME_ACLS_SCRIPT, { COWORK_PRIVATE_DIR: dir })).trim();
  if (answer !== 'True' && answer !== 'False') throw new Error('Windows did not report whether the volume keeps access lists');
  return answer === 'True';
}

/* After an access-list step failed: a volume that keeps no access lists has no
 * list and no owner to protect a folder with, so the folder is used as it is,
 * with the warning. A volume that keeps them leaves the failure standing.
 * If Windows cannot identify the filesystem under Constrained Language,
 * the `constrained-language` refusal explains the failed check. */
async function usedWithoutAccessLists(dir: string): Promise<boolean> {
  let keeps: boolean;
  try {
    keeps = await volumeKeepsAccessLists(dir);
  } catch (err) {
    if (err instanceof PrivateFolderError) throw err;
    diagnostic(LOGGER, 'WARNING', 'private_files_could_not_ask_whether_a_volume_keeps_access_lists', '[private-files] could not ask whether a volume keeps access lists', err);
    return false;
  }
  if (keeps) return false;
  warnModesNotKept(dir, 'volume_keeps_no_acls');
  return true;
}

/* A UNC path, `\\server\share\...`, or its `\\?\UNC\` form. Windows names the
 * real path of anything on a network share this way, a drive letter mapped to
 * a share included. `\\?\C:\` and `\\.\` paths are local. */
const UNC_PATH = /^(?:\\\\\?\\UNC\\|\\\\(?![?.]\\))/i;

/* Whether `dir` is on a network share, by its real path. False when that path
 * can't be read, so such a folder is treated as local. */
function onNetworkShare(dir: string): boolean {
  try {
    return UNC_PATH.test(fs.realpathSync.native(dir));
  } catch {
    return false;
  }
}

/* Whether a folder whose owner `isAcceptedOwner` refuses, `owner`, sits on a
 * volume that records no owner, where every entry reports a foreign one. Only
 * a network share can record no owner and still keep access lists, so only
 * there does a probe decide (`probeOwnerOnWindows`). A local volume records
 * every owner unless it keeps no access lists at all, as FAT and exFAT keep
 * none (`usedWithoutAccessLists`); a probe there would let the account that
 * owns the folder decide. If Windows cannot identify the filesystem in
 * Constrained Language mode, report the failed check for Everyone, the
 * owner Windows reports on a volume with no security. Any other foreign
 * owner still causes an ownership refusal. */
async function recordsNoOwner(dir: string, owner: string): Promise<boolean> {
  if (onNetworkShare(dir)) {
    if ((await probeOwnerOnWindows(dir)) !== 'not-recorded') return false;
    warnModesNotKept(dir, 'owner_not_kept');
    return true;
  }
  try {
    return await usedWithoutAccessLists(dir);
  } catch (err) {
    if (err instanceof PrivateFolderError && err.refusal === 'constrained-language' && owner !== EVERYONE_SID) return false;
    throw err;
  }
}

/* SYSTEM and Administrators, as SDDL writes them. With the user's own SID,
 * they are the only accounts the owner-only list grants anything: each gets
 * full control that every file and folder below inherits, and the list
 * replaces the folder's own list whole (`ownerOnlySddl`). It holds no OWNER
 * RIGHTS entry, which means whoever owns the folder, and the owner check
 * above is what decides that; and no grant to another account, whoever added
 * it. anton's `owner_only_sddl` and cowork-server's `_owner_only_entries`
 * build the same list. */
const OWNER_ONLY_GRANTEES = ['SY', 'BA'];

/* One ACE in SDDL: type, flags, rights, object, inherited object, SID. An
 * entry with a condition, such as `(XA;OICI;FA;;;WD;(Member_of {SID(WD)}))`,
 * carries a seventh field in parentheses of its own, so it never matches. */
const SDDL_ACE = /^\(([A-Z]+);([A-Z]*);([A-Za-z0-9]+);[^;()]*;[^;()]*;([A-Za-z0-9-]+)\)$/;

/* The kinds of entry that only take rights away: deny, object deny and
 * callback deny. Every other kind in a folder's list allows something.
 * anton's and cowork-server's `_SDDL_DENY_KINDS` are the same set. */
const SDDL_DENY_KINDS = new Set(['D', 'OD', 'XD']);

/* One entry of a folder's list, as SDDL writes it, such as `(A;OICI;FA;;;SY)`. */
interface SddlEntry {
  /** The entry as written. */
  text: string;
  /** Its kind, such as `A` (allow) or `D` (deny). */
  kind: string;
  /** Its flags, such as `OI`, `CI`, `IO` or `ID` (inherited). */
  flags: ReadonlySet<string>;
  /** Its rights, such as `FA` for full control, or a hex mask. */
  rights: string;
  /** The account or group, as a SID or an SDDL alias such as `SY`. */
  sid: string;
}

/* A folder's list as SDDL writes it (`readSddlList`). */
interface SddlList {
  /** Its flags, such as `P` for a list protected from its parent's. */
  flags: readonly string[];
  /** Its entries, in order, with null for one this doesn't read, such as one with a condition. */
  entries: (SddlEntry | null)[];
}

/* The `D:` list in `sddl`, which is a list alone, such as `D:PAI(A;OICI;FA;;;SY)`,
 * or what `icacls /save` writes: the folder's name on one line and its list
 * on the next. Each entry is split from the next by its parentheses, so an
 * entry with a condition, which holds parentheses of its own, is one entry
 * this doesn't read. Null when there is no list, or when it isn't read whole:
 * it ends inside an entry, or something other than a `S:` list follows it. */
function readSddlList(sddl: string): SddlList | null {
  const line = sddl.split(/\r?\n/).find((text) => text.startsWith('D:'));
  const head = line === undefined ? null : /^D:((?:NO_ACCESS_CONTROL|AI|AR|P)*)/.exec(line);
  if (line === undefined || head === null) return null;
  const entries: (SddlEntry | null)[] = [];
  let at = head[0].length;
  while (line[at] === '(') {
    let depth = 0;
    let end = at;
    for (; end < line.length; end += 1) {
      if (line[end] === '(') depth += 1;
      else if (line[end] === ')' && --depth === 0) break;
    }
    if (end === line.length) return null;
    entries.push(sddlEntry(line.slice(at, end + 1)));
    at = end + 1;
  }
  const rest = line.slice(at);
  if (rest !== '' && !rest.startsWith('S:')) return null;
  return { flags: head[1].match(/NO_ACCESS_CONTROL|AI|AR|P/g) ?? [], entries };
}

function sddlEntry(text: string): SddlEntry | null {
  const parts = SDDL_ACE.exec(text);
  if (parts === null) return null;
  const [, kind, flags, rights, sid] = parts;
  // Each ACE flag is two letters, so `CIOI` holds CI and OI, not IO.
  return { text, kind, flags: new Set(flags.match(/.{1,2}/g) ?? []), rights, sid };
}

/** Whether a folder's DACL, as SDDL, already is the owner-only list
 *  (`ownerOnlySddl`): inheritance off (`D:P`), no inherited entry (`ID`),
 *  SYSTEM, Administrators and the user, each by its alias or its SID, with
 *  full control (`FA`, the form Windows writes; a hex mask doesn't count)
 *  that files and folders below inherit (`OI` and `CI`, without `IO`), and no
 *  entry that allows anything to any other account or group, OWNER RIGHTS
 *  (`OW`) included, whoever added it. A deny entry may name anyone, since it
 *  only takes rights away. `NP` doesn't decide: it stops the grant one level
 *  down, which gives no other account anything. SDDL writes some SIDs by an
 *  alias, such as `LS`, `AU`, `BU`, `WD`, `NS` or `OW`: only `SY`, `BA` and
 *  the user's own forms (`sddlForms`, by this computer's account domain,
 *  `machineDomain`) name one of the three, so any other
 *  alias counts as another account, and the apply that follows writes a list
 *  that holds none. The list is read whole or not at all (`readSddlList`): an
 *  entry this doesn't read, such as a grant with a condition, which could
 *  hold for every account, fails the check wherever it sits, and the apply
 *  writes a list without it. anton's `_sddl_is_owner_only` and
 *  cowork-server's `sddl_is_owner_only` read a list by the same rule. */
export function sddlIsOwnerOnly(sddl: string, userSid: string, machineDomain: string | null | undefined = machineAccountDomain): boolean {
  const list = readSddlList(sddl);
  if (list === null || !list.flags.includes('P')) return false;
  const owners = [['SY', SYSTEM_SID], ['BA', ADMINISTRATORS_SID], sddlForms(userSid, machineDomain)];
  const granted = new Set<string>();
  for (const entry of list.entries) {
    if (entry === null || entry.flags.has('ID')) return false;
    if (SDDL_DENY_KINDS.has(entry.kind)) continue;
    if (!owners.some((forms) => forms.includes(entry.sid))) return false;
    if (entry.kind === 'A' && entry.rights === 'FA' && entry.flags.has('OI') && entry.flags.has('CI') && !entry.flags.has('IO')) granted.add(entry.sid);
  }
  return owners.every((forms) => forms.some((form) => granted.has(form)));
}

/** The owner-only list, in SDDL, that replaces the folder list `current`
 *  whole for `userSid`. Each explicit deny entry `current` holds stays, first,
 *  as Windows orders a list: it only takes rights away. Then SYSTEM,
 *  Administrators and the user each get full control, which every file and
 *  folder below inherits (`OWNER_ONLY_GRANTEES`). Nothing else stays: no
 *  inherited entry, since the list is protected from its parent's, and no
 *  other allow entry, such as OWNER RIGHTS or a grant to another account,
 *  whoever added it. Plain deny entries stay; an entry with a condition goes,
 *  whether it allows or denies, and so does an object deny entry, as in
 *  anton's `owner_only_sddl` and cowork-server's `_owner_only_entries`. The
 *  list grants only SYSTEM, Administrators and the user, so a deny entry it
 *  drops could only give one of them more, never another account.
 *  `sddlIsOwnerOnly` accepts the result. Throws when `current` holds a list
 *  this can't read whole (`readSddlList`), which may hold deny entries the
 *  result would drop; a `current` with no list at all holds none. */
export function ownerOnlySddl(current: string, userSid: string): string {
  const denials = (readSavedList(current)?.entries ?? []).filter((entry): entry is SddlEntry => entry !== null && entry.kind === 'D' && !entry.flags.has('ID'));
  const grants = [...OWNER_ONLY_GRANTEES, userSid].map((sid) => `(A;OICI;FA;;;${sid})`);
  return `D:PAI${denials.map((entry) => entry.text).join('')}${grants.join('')}`;
}

/* The list in `saved`, what `icacls /save` wrote (`readSddlList`), or null
 * when it holds no list at all. Throws when it holds a list this can't read
 * whole, which may hold deny entries a list made from it would drop. */
function readSavedList(saved: string): SddlList | null {
  const list = readSddlList(saved);
  if (list === null && /^D:/m.test(saved)) throw new Error('Windows saved an access list Cowork can’t read whole');
  return list;
}

/* Replace `dir`'s own list whole with the owner-only one for `userSid`
 * (`ownerOnlySddl`), in one icacls call (`replaceOwnList`). This replaces only
 * the folder's own list, as anton's and cowork-server's applies do. Removing a
 * grant to another account placed on an entry below the folder is Cowork's
 * alone: each check here that reads the owners below such a folder does it
 * (`removeGrantsToOthers`), and anton and cowork-server leave such a grant as
 * it is. A list that can't be saved, or read whole once saved
 * (`ownerOnlySddl`), rejects, and the caller refuses the folder: the list that
 * replaced it would drop its deny entries. */
function applyOwnerOnlyList(dir: string, userSid: string): Promise<void> {
  return replaceOwnList(dir, userSid, true, (saved) => ownerOnlySddl(saved, userSid));
}

/* icacls /restore can require a privilege a standard account lacks even
 * when it owns the entry. Request WRITE_DAC directly, without changing
 * owner, group or audit rules. No path or ACL text becomes script source.
 * Like the volume probe, this fallback needs Full Language. */
const SET_DACL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using Microsoft.Win32.SafeHandles;

public static class CoworkPrivateAcl {
    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo {
        public uint Attributes, CreatedLow, CreatedHigh, AccessLow, AccessHigh, WrittenLow, WrittenHigh;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr sa, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [DllImport("advapi32.dll")]
    static extern uint GetSecurityInfo(SafeFileHandle h, int type, uint info, IntPtr owner, IntPtr group, IntPtr acl, IntPtr sacl, out IntPtr sd);
    [DllImport("advapi32.dll")]
    static extern int GetSecurityDescriptorLength(IntPtr sd);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("advapi32.dll")]
    static extern uint SetSecurityInfo(SafeFileHandle h, int type, uint info, IntPtr owner, IntPtr group, byte[] acl, IntPtr sacl);

    static RawSecurityDescriptor Read(SafeFileHandle h) {
        IntPtr sd;
        uint status = GetSecurityInfo(h, 1, 5, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out sd);
        if (status != 0) throw new Win32Exception((int)status);
        try {
            byte[] bytes = new byte[GetSecurityDescriptorLength(sd)];
            Marshal.Copy(sd, bytes, 0, bytes.Length);
            return new RawSecurityDescriptor(bytes, 0);
        } finally { LocalFree(sd); }
    }

    static bool Protected(RawSecurityDescriptor sd) {
        return (sd.ControlFlags & ControlFlags.DiscretionaryAclProtected) != 0;
    }

    // Windows computes inheritance. The explicit rules, including denies,
    // must still be there in order when we read the descriptor back.
    static string ExplicitRules(RawAcl acl) {
        var explicitRules = new System.Text.StringBuilder();
        foreach (GenericAce ace in acl) {
            if (ace.IsInherited) continue;
            byte[] bytes = new byte[ace.BinaryLength];
            ace.GetBinaryForm(bytes, 0);
            explicitRules.Append(Convert.ToBase64String(bytes)).Append('|');
        }
        return explicitRules.ToString();
    }

    public static string Apply(string path, uint volume, ulong index, string user, string list) {
        // READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES, OPEN_EXISTING,
        // BACKUP_SEMANTICS | OPEN_REPARSE_POINT. Deny delete sharing.
        using (var h = CreateFileW(path, 0x60080, 3, IntPtr.Zero, 3, 0x2200000, IntPtr.Zero)) {
            FileInfo info;
            if (h.IsInvalid || !GetFileInformationByHandle(h, out info)) throw new Win32Exception();
            if (info.Volume != volume || (((ulong)info.IndexHigh << 32) | info.IndexLow) != index ||
                (info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) == 0 && info.Links != 1))
                throw new InvalidOperationException("Entry changed or linked");
            string owner = Read(h).Owner.Value;
            if (owner != user && owner != "S-1-5-18" && owner != "S-1-5-32-544")
                throw new InvalidOperationException("Unexpected owner");
            var wanted = new RawSecurityDescriptor(list);
            RawAcl acl = wanted.DiscretionaryAcl;
            if (acl == null) throw new InvalidOperationException("Missing DACL");
            byte[] bytes = new byte[acl.BinaryLength];
            acl.GetBinaryForm(bytes, 0);
            uint flags = 4u | (Protected(wanted) ? 0x80000000u : 0x20000000u);
            uint status = SetSecurityInfo(h, 1, flags, IntPtr.Zero, IntPtr.Zero, bytes, IntPtr.Zero);
            if (status != 0) throw new Win32Exception((int)status);
            var actual = Read(h);
            if (actual.Owner.Value != owner || actual.DiscretionaryAcl == null || Protected(actual) != Protected(wanted) ||
                ExplicitRules(acl) != ExplicitRules(actual.DiscretionaryAcl))
                throw new InvalidOperationException("Could not verify DACL");
            return actual.GetSddlForm(AccessControlSections.Access);
        }
    }
}
'@
[CoworkPrivateAcl]::Apply($env:COWORK_ACL_ENTRY, $env:COWORK_ACL_VOLUME, $env:COWORK_ACL_INDEX, $env:COWORK_ACL_USER, $env:COWORK_ACL_LIST)
`;

/* Replace `entry`'s own list with what `rewrite` makes of it, in one icacls
 * call, or leave it as it is when `rewrite` returns null. `icacls /save`
 * writes the entry's name in its folder, then its list in SDDL, in UTF-16, to
 * a file only the user can change (`scratchParent`). Only the list in that
 * file changes: the name stays as icacls wrote it. `icacls /restore`, run on
 * the folder that holds the entry, then sets the list from the file, and
 * Windows passes what it grants to every file and folder below. `/L` saves
 * and sets a link's own list, never its target's. An entry whose path is long
 * enough to need `\\?\` gets it, as the owner read's do (`ownerReadPath`),
 * and so does its folder, since `/restore` reaches the entry by the folder's
 * path and the name. */
async function replaceOwnList(entry: string, userSid: string, root: boolean, rewrite: (saved: string) => string | null): Promise<void> {
  const seen = fs.lstatSync(entry, { bigint: true });
  const namespaced = entry.length >= NAMESPACED_FROM_CHARS;
  const asIcaclsReads = (target: string) => (namespaced ? path.toNamespacedPath(target) : target);
  const folder = fs.mkdtempSync(path.join(scratchParent(), 'cowork-acl-'));
  try {
    const file = path.join(folder, 'acl');
    await runIcacls([asIcaclsReads(entry), '/save', file, '/L', '/Q']);
    const saved = fs.readFileSync(file).toString('utf16le');
    const nameEnds = saved.indexOf('\r\n');
    if (nameEnds < 0) throw new Error('icacls saved no access list');
    const list = rewrite(saved.slice(nameEnds + 2));
    if (list === null) return;
    fs.writeFileSync(file, Buffer.from(`${saved.slice(0, nameEnds)}\r\n${list}\r\n`, 'utf16le'));
    try {
      await runIcacls([asIcaclsReads(path.dirname(entry)), '/restore', file, '/L', '/Q']);
    } catch (err) {
      // ERROR_NOT_ALL_ASSIGNED. Other failures retain the original refusal.
      if ((err as { code?: unknown } | null)?.code !== 1300) throw err;
      if ((await runPowerShell(LANGUAGE_MODE_SCRIPT, {})).trim() !== 'FullLanguage') throw err;
      const actual = (await runPowerShell(SET_DACL_SCRIPT, {
        COWORK_ACL_ENTRY: asIcaclsReads(entry),
        COWORK_ACL_VOLUME: String(seen.dev),
        COWORK_ACL_INDEX: String(BigInt.asUintN(64, seen.ino)),
        COWORK_ACL_USER: userSid,
        COWORK_ACL_LIST: list,
      })).trim();
      const now = fs.lstatSync(entry, { bigint: true });
      if (now.dev !== seen.dev || now.ino !== seen.ino) throw new ChangedWhileChecked(entry);
      const verified = root ? sddlIsOwnerOnly(actual, userSid) : withoutGrantsToOthers(actual, userSid, seen.isDirectory()) === null;
      if (!verified) throw new Error('Windows did not set the private access list', { cause: err });
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/* The accounts an entry below an owner-only folder may grant anything, as
 * SDDL writes them: SYSTEM, Administrators, the user, and OWNER RIGHTS, which
 * stands for the entry's own owner, one the same owner read has accepted
 * (`isAcceptedOwner`) before anything acts on the entry's list. Python's
 * `os.mkdir(mode=0o700)` gives a folder a list that grants its owner only
 * through OWNER RIGHTS, so that entry stays. The owner-only folder's own list
 * holds none (`ownerOnlySddl`). */
function grantedBelow(userSid: string): string[] {
  return ['SY', SYSTEM_SID, 'BA', ADMINISTRATORS_SID, 'OW', OWNER_RIGHTS_SID, ...sddlForms(userSid)];
}

/* Whether `entry` allows anything to an account `grantedBelow` doesn't name.
 * A deny entry only takes rights away. */
function allowsAnotherAccount(entry: SddlEntry, userSid: string): boolean {
  return !SDDL_DENY_KINDS.has(entry.kind) && !grantedBelow(userSid).includes(entry.sid);
}

/* The `D:` list of a security descriptor as Get-Acl's `Sddl` writes it, after
 * its owner and its group, such as `O:BAG:SYD:AI(A;ID;FA;;;SY)`. */
const DESCRIPTOR_LIST = /^(?:O:(?:S-1-\d+(?:-\d+)+|[A-Z]{2}))?(?:G:(?:S-1-\d+(?:-\d+)+|[A-Z]{2}))?(D:.*)$/;

/* What an entry's own list grants accounts `grantedBelow` doesn't name
 * (`grantsOfList`). */
interface ListGrants {
  /** The list must change whatever its folder's list passes down: it allows
   *  another account something by an entry of its own, holds an entry this
   *  can't read, such as a grant with a condition, isn't there or can't be
   *  read whole, admits everyone (`NO_ACCESS_CONTROL`), or is protected from
   *  its folder's list and still holds an allow for another account marked
   *  inherited, which no new list of its folder reaches. */
  ofItsOwn: boolean;
  /** It holds an allow for another account marked inherited (`ID`). */
  inherited: boolean;
  /** It passes an allow for another account down to the entries below it
   *  (`OI` or `CI`), whether that entry is its own or marked inherited. */
  passedDown: boolean;
  /** It is protected from its folder's list (`P`). */
  protected: boolean;
  /** Whether it lets another account write the entry (`grantsWrite`), by an
   *  allow entry of its own or one marked inherited, or admits everyone
   *  (`some`); or it holds an entry this can't read, such as one with a
   *  condition, or isn't there or can't be read whole (`unknown`). */
  othersWrite: 'none' | 'some' | 'unknown';
  /** It passes a write grant for another account down (`OI` or `CI`). */
  passesDownWrite: boolean;
}

/* The rights SDDL writes by name that let an account change a file or a
 * folder, or what it holds: full control and write, generic or file
 * (`FA`, `FW`, `GA`, `GW`), delete, change the list or the owner (`SD`,
 * `WD`, `WO`), the directory-service names Windows writes for a file's
 * write data, append, write extended attributes, delete child and write
 * attributes bits (`DC`, `LC`, `RP`, `DT`, `CR`), and the registry names it
 * writes for an exact mask whatever the object (`KA`, 0xF003F; `KW`,
 * 0x20006; `KR` and `KX`, 0x20019, whose 0x10 is write extended attributes,
 * as `RP`'s is). */
const WRITE_RIGHT_NAMES = new Set(['FA', 'FW', 'GA', 'GW', 'SD', 'WD', 'WO', 'DC', 'LC', 'RP', 'DT', 'CR', 'KA', 'KW', 'KR', 'KX']);

/* The same rights as access mask bits: write data or add file, append or add
 * subfolder, write extended attributes, delete child, write attributes,
 * delete, change the list, take ownership, generic all and generic write. */
const WRITE_RIGHT_BITS = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

/* CREATOR OWNER and CREATOR GROUP, which a list passes down as a grant to
 * whoever makes each new entry, on that entry alone: no grant to another
 * account over what the user made. A drive's root passes one down. */
const CREATOR_SIDS = new Set(['CO', 'CG', 'S-1-3-0', 'S-1-3-1']);

/* Whether `rights`, an ACE's rights as SDDL writes them, by name or as a hex
 * mask, let an account write the entry. */
function grantsWrite(rights: string): boolean {
  if (/^0x[0-9a-f]+$/i.test(rights)) return (parseInt(rights, 16) & WRITE_RIGHT_BITS) !== 0;
  return (rights.match(/.{2}/g) ?? []).some((name) => WRITE_RIGHT_NAMES.has(name));
}

/* What an entry's own list, in its security descriptor `sddl` as Get-Acl
 * writes it, grants other accounts (`allowsAnotherAccount`). Whether an entry
 * marked inherited needs a change of its own depends on its folder's list too
 * (`grantingOthersOf`). */
function grantsOfList(sddl: string, userSid: string): ListGrants {
  const own = DESCRIPTOR_LIST.exec(sddl)?.[1];
  const list = own === undefined ? null : readSddlList(own);
  if (list === null) return { ofItsOwn: true, inherited: false, passedDown: false, protected: false, othersWrite: 'unknown', passesDownWrite: false };
  if (list.flags.includes('NO_ACCESS_CONTROL')) return { ofItsOwn: true, inherited: false, passedDown: false, protected: false, othersWrite: 'some', passesDownWrite: false };
  const others = list.entries.filter((entry): entry is SddlEntry => entry !== null && allowsAnotherAccount(entry, userSid));
  const inherited = others.some((entry) => entry.flags.has('ID'));
  const writes = others.filter((entry) => grantsWrite(entry.rights) && !CREATOR_SIDS.has(entry.sid));
  const passesDown = (entry: SddlEntry) => entry.flags.has('OI') || entry.flags.has('CI');
  return {
    ofItsOwn: list.entries.includes(null) || others.some((entry) => !entry.flags.has('ID')) || (inherited && list.flags.includes('P')),
    inherited,
    passedDown: others.some(passesDown),
    protected: list.flags.includes('P'),
    othersWrite: writes.length > 0 ? 'some' : list.entries.includes(null) ? 'unknown' : 'none',
    passesDownWrite: writes.some(passesDown),
  };
}

/* `saved`, a list `icacls /save` wrote for a folder (`folder`) or a file,
 * without each entry that allows anything to another account
 * (`allowsAnotherAccount`), inherited or not, or that this can't read, such
 * as one with a condition, a conditional or callback deny entry included,
 * since this can't tell whom it admits; null when it holds none. The rest
 * stays as it was: the list's flags, so a list protected from its folder's
 * stays protected, its deny entries this reads, and its grants to SYSTEM,
 * Administrators, the user and OWNER RIGHTS. When what stays gives the user's own SID no full
 * control (`userHasFullControl`), passed down below a folder, as a list that admitted the user only
 * through a group, such as Users or Authenticated Users, gives once that
 * group's grant goes, the user's own full control joins the list's own
 * entries, passed down below a folder (`OI` and `CI`). A protected list could
 * otherwise admit no one, and the user would lose their own entry. A list
 * that admits everyone (`NO_ACCESS_CONTROL`), or no list at all, becomes an
 * empty list that takes what its folder passes down. Throws when the list
 * can't be read whole (`readSavedList`). */
function withoutGrantsToOthers(saved: string, userSid: string, folder: boolean): string | null {
  const list = readSavedList(saved);
  if (list === null || list.flags.includes('NO_ACCESS_CONTROL')) return 'D:';
  const kept = list.entries.filter((entry): entry is SddlEntry => entry !== null && !allowsAnotherAccount(entry, userSid));
  if (kept.length === list.entries.length) return null;
  const texts = kept.map((entry) => entry.text);
  if (!kept.some((entry) => userHasFullControl(entry, userSid, folder))) {
    // Windows orders a list's own entries before the ones it inherited.
    const inheritedFrom = kept.findIndex((entry) => entry.flags.has('ID'));
    texts.splice(inheritedFrom < 0 ? texts.length : inheritedFrom, 0, `(A;${folder ? 'OICI' : ''};FA;;;${userSid})`);
  }
  return `D:${list.flags.join('')}${texts.join('')}`;
}

/* Whether `entry` gives the user's own SID full control of the entry itself:
 * an allow entry with `FA`, the form Windows writes, that isn't inherit-only
 * (`IO`), and, for a `folder`, one that every file and folder below inherits
 * too (`OI` and `CI`, without `NP`), the shape `sddlIsOwnerOnly` requires.
 * A folder grant that reaches only the folder would leave each entry below
 * that inherits its list admitting no one once a group's grant goes. */
function userHasFullControl(entry: SddlEntry, userSid: string, folder: boolean): boolean {
  if (entry.kind !== 'A' || entry.rights !== 'FA' || entry.flags.has('IO') || !sddlForms(userSid).includes(entry.sid)) return false;
  return !folder || (entry.flags.has('OI') && entry.flags.has('CI') && !entry.flags.has('NP'));
}

/* Give `entry`, a file `seen` shows with a second name, its own copy under the
 * same name, in place of a rewrite of its own list. NTFS keeps one list per
 * file, not per name, so a change of its list would reach every other name,
 * and one can sit outside the private folder, as a file the user shares from
 * a team folder and hard-linked here does. The copy is made beside it with
 * CopyFile, which gives a new file only what its folder's list passes down.
 * The name is then renamed aside, the copy renamed into its place, and the
 * aside name removed: Windows refuses a rename over a read-only file, which
 * CopyFile copies the attribute of, but renames the read-only file itself.
 * This changes nothing at any other name: each keeps the file, its list and
 * its attributes. That covers only a file whose own list Cowork rewrites. A
 * new list that an apply or a rewrite of a folder above passes down reaches a
 * file with a second name below it at every name, as Windows passes it to
 * the one list the file has. Nothing holds the file open at a rename, which
 * Windows refuses over an open file. Throws when the name no longer holds
 * that file, when a rename fails, and then the name holds the file it held,
 * unless renaming it back fails too, and then the file has only its aside
 * name, which a warning gives, and when the aside name can't be removed, and
 * then the name holds the copy; the copy is removed whenever the name doesn't
 * hold it. */
function giveOwnCopyOnWindows(entry: string, seen: fs.BigIntStats): void {
  const suffix = crypto.randomBytes(6).toString('hex');
  const copy = `${entry}.${suffix}.tmp`;
  const aside = `${entry}.${suffix}.old`;
  fs.copyFileSync(entry, copy, fs.constants.COPYFILE_EXCL);
  try {
    const now = fs.lstatSync(entry, { bigint: true });
    if (now.dev !== seen.dev || now.ino !== seen.ino) throw new ChangedWhileChecked(entry);
    fs.renameSync(entry, aside);
  } catch (err) {
    fs.rmSync(copy, { force: true });
    throw err;
  }
  try {
    fs.renameSync(copy, entry);
  } catch (err) {
    try {
      fs.renameSync(aside, entry);
    } catch (back) {
      // The file now has only the name it was set aside under, which the warning gives.
      diagnostic(LOGGER, 'WARNING', 'private_files_left_a_file_under_the_name_it_set_it_aside_under', '[private-files] could not put a file back under its own name below a private folder after its copy could not take that name; it is under the name in this entry, and renaming it back restores it', { entry, now: aside }, back);
    } finally {
      fs.rmSync(copy, { force: true });
    }
    throw err;
  }
  fs.rmSync(aside);
}

/* icacls's exit code when Windows denies what it asks, as it exits with the
 * Windows error: ERROR_ACCESS_DENIED. */
const ICACLS_ACCESS_DENIED = 5;

/* Whether `err`, from changing an entry's list or giving it its own copy,
 * says Windows won't let the user: icacls exits with ERROR_ACCESS_DENIED, or
 * Node's copy or rename fails with EPERM or EACCES (`DENIED_CODES`). A run
 * that times out, a check that finds the entry changed, or an I/O error says
 * nothing about what Windows allows. */
function windowsDeniedTheChange(err: unknown): boolean {
  const code: unknown = (err as { code?: unknown } | null)?.code;
  return code === ICACLS_ACCESS_DENIED || (typeof code === 'string' && DENIED_CODES.has(code));
}

/* What kept `removeGrantsToOthers` from changing an entry's list. */
interface ListNotChanged {
  entry: string;
  err: unknown;
}

/* Remove each grant to another account that the own list of each of
 * `entries`, entries below an owner-only folder, holds
 * (`withoutGrantsToOthers`). Any account that could change an entry's list
 * while an older build left the folder open, as an inherited full-control
 * grant allows, could have added such a grant, and the owner-only list
 * replaces only the folder's own list. Windows' default bypass traverse
 * checking would let that account open the entry by its full path. One entry
 * at a time, in the order given, which puts a folder before what it holds: a
 * folder's new list reaches what is below it too, so an entry whose saved
 * list no longer holds such a grant is left as it is. A file with a second
 * name whose own list holds such a grant gets its own copy under the same
 * name instead, so its other names keep the list it had
 * (`giveOwnCopyOnWindows`); one below a folder whose new list Windows passes
 * down gets that list at every name. Each owner comes from
 * `security`, the owner read of `paths`. An entry SYSTEM or Administrators
 * own whose list Windows won't let the user change (`windowsDeniedTheChange`),
 * as one an elevated installer left with a protected list that gives the user
 * no right to change it, is passed over,
 * with a warning that names it and says what to do: only the user can't
 * change it, and an administrator could already read what it holds, so
 * refusing it would stop the use at every launch without stopping any harm.
 * Otherwise it stops at the first entry whose list it can't change, the
 * user's own included, or one of SYSTEM's or Administrators' that fails for
 * another cause, as a run that times out, and returns it, so the walk runs
 * again at the next launch. */
async function removeGrantsToOthers(entries: readonly string[], paths: readonly string[], security: WindowsSecurity): Promise<ListNotChanged | null> {
  if (entries.length === 0) return null;
  diagnostic(LOGGER, 'WARNING', 'private_files_removes_grants_to_other_accounts_below_a_private_folder', '[private-files] removing grants to other accounts from entries below a private folder', { count: entries.length });
  const owners = new Map(paths.map((entry, index) => [entry, security.owners[index]]));
  for (const entry of entries) {
    try {
      const seen = fs.lstatSync(entry, { bigint: true });
      if (seen.isFile() && seen.nlink > 1n) giveOwnCopyOnWindows(entry, seen);
      else await replaceOwnList(entry, security.user, false, (saved) => withoutGrantsToOthers(saved, security.user, seen.isDirectory()));
    } catch (err) {
      const owner = owners.get(entry);
      if (owner?.kind === 'owner' && (owner.sid === SYSTEM_SID || owner.sid === ADMINISTRATORS_SID) && windowsDeniedTheChange(err)) {
        diagnostic(LOGGER, 'WARNING', 'private_files_left_a_grant_to_another_account_on_an_entry_an_administrator_owns', '[private-files] could not remove a grant to another account from an entry SYSTEM or Administrators own below a private folder, since Windows does not let you change its access list; delete the entry, or ask an administrator to remove that access', { entry }, err);
        continue;
      }
      diagnostic(LOGGER, 'WARNING', 'private_files_could_not_remove_a_grant_to_another_account', '[private-files] could not remove a grant to another account from an entry below a private folder', err);
      return { entry, err };
    }
  }
  return null;
}

/* The ways SDDL can write a SID: this computer's own account with RID 500 is
 * `LA` and the one with RID 501 `LG`, as a CI runner's built-in Administrator
 * shows. A domain's accounts with those RIDs are not: on a computer joined to
 * a domain, `LA` and `LG` still name this computer's own Administrator and
 * Guest, so they name the user only when the user's SID is in
 * `machineDomain`, this computer's account domain (`machineAccountDomain`).
 * Where that could not be read, they count as other accounts. anton and
 * cowork-server map them by the same rule. */
function sddlForms(sid: string, machineDomain: string | null | undefined = machineAccountDomain): string[] {
  const alias = ({ '500': 'LA', '501': 'LG' } as Record<string, string>)[sid.slice(sid.lastIndexOf('-') + 1)];
  return hasLocalAlias(sid) && alias && typeof machineDomain === 'string' && sid === `${machineDomain}-${sid.slice(sid.lastIndexOf('-') + 1)}` ? [sid, alias] : [sid];
}

/* `icacls /save` reads the folder's own list and walks nothing below it, into
 * a file only the user can change (`scratchParent`). A folder whose path is
 * long enough to need `\\?\` gets it (`ownerReadPath`), as every other icacls
 * call does, or the save would fail and the list be applied again at every
 * use. False whenever the list can't be read or parsed, so the caller applies
 * it. */
function aclIsOwnerOnly(dir: string, userSid: string): Promise<boolean> {
  let folder: string;
  try {
    folder = fs.mkdtempSync(path.join(scratchParent(), 'cowork-acl-'));
  } catch {
    return Promise.resolve(false);
  }
  const saved = path.join(folder, 'acl');
  return new Promise((resolve) => {
    execFile(icaclsPath(), [ownerReadPath(dir), '/save', saved, '/L', '/Q'], { windowsHide: true, timeout: 30_000, killSignal: 'SIGKILL' }, (err) => {
      try {
        resolve(!err && sddlIsOwnerOnly(fs.readFileSync(saved).toString('utf16le'), userSid));
      } catch {
        resolve(false);
      } finally {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    });
  });
}

/* The file restrictToOwnerOnWindows writes inside a folder once icacls exited
 * 0, so once the list reached every entry below. It names the folder's
 * identity as it was before the apply, so a folder replaced since, or one a
 * cut-short apply left owner-only at the top only, is applied again. Like the
 * pass's markers (`markerNames`), it has a second name for when another kind
 * of entry holds the first. */
const OWNER_ONLY_MARKER = '.owner-only-list';

/* The names of the finished-apply marker inside `dir` that hold a regular
 * file, whose owners restrictToOwnerOnWindows reads with the folder's own. */
function ownerOnlyMarkerFiles(dir: string): string[] {
  return markerNames(OWNER_ONLY_MARKER).map((name) => path.join(dir, name)).filter(isRegularFile);
}

function folderIdentity(dir: string): string {
  const seen = fs.lstatSync(dir, { bigint: true });
  return JSON.stringify({ dev: String(seen.dev), ino: String(seen.ino) });
}

/* False unless one of `markers`, files whose owner `isAcceptedOwner` accepts,
 * is still a regular file with one name that names the folder's identity, so
 * the caller applies the list. Another account that could write the folder
 * while it was open could have planted such a file, and then cut the first
 * apply short, for example with an entry below whose list denies the user
 * WRITE_DAC: a file of its own never counts. */
function ownerOnlyMarkerMatches(dir: string, markers: readonly string[]): boolean {
  return markers.some((marker) => {
    try {
      const seen = fs.lstatSync(marker);
      return seen.isFile() && seen.nlink === 1 && fs.readFileSync(marker, 'utf8').trim() === folderIdentity(dir);
    } catch {
      return false;
    }
  });
}

/* Written at the first marker name that is free or holds a file. A folder or a
 * link at both names leaves no marker, with a warning: the list stays applied,
 * and the next use applies it again. */
function recordOwnerOnlyMarker(dir: string, identity: string): void {
  for (const name of markerNames(OWNER_ONLY_MARKER)) {
    const marker = path.join(dir, name);
    let seen: fs.Stats | null = null;
    try {
      seen = fs.lstatSync(marker);
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') throw err;
    }
    if (seen !== null && !seen.isFile()) continue;
    if (seen !== null) fs.rmSync(marker, { force: true });
    fs.writeFileSync(marker, `${identity}\n`, { flag: 'wx' });
    return;
  }
  diagnostic(LOGGER, 'WARNING', 'private_files_could_not_record_an_owner_only_list', '[private-files] another entry holds every name of the owner-only list marker; the list is applied again at the next use');
}

/* Whether `dir` lists `name`, compared without case, as Windows compares names. */
function listsName(dir: string, name: string): boolean {
  const wanted = name.toLowerCase();
  return fs.readdirSync(dir).some((listed) => listed.toLowerCase() === wanted);
}

/* Windows denied the lstat of `entry`, inside `dir`, or the listing of `dir`
 * itself, which `entry` then names. Another Cowork user's first task in a
 * shared checkout leaves `.claude-mindshub` with that account's owner-only
 * list, which admits neither the user nor the lstat nor the listing. So
 * `dir`'s owner, read the way every owner is (`readWindowsOwners`), says which
 * case it is: a folder another account owns is refused as that account's, a
 * link as a link, and an entry whose folder's owner Windows won't show either
 * is refused as possibly another account's. A folder the user, Administrators
 * or SYSTEM owns leaves the denial unexplained, so it stands as it is. */
async function refuseDeniedEntry(dir: string, entry: string, denial: unknown): Promise<never> {
  let verdict: OwnerVerdict | 'gone';
  try {
    [verdict] = verdictsOf(await readWindowsOwners([dir]));
  } catch (err) {
    throw new PrivateFolderError('owner-unreadable', entry, { cause: err });
  }
  if (verdict === 'another-owner') throw new PrivateFolderError('another-owner', dir, { cause: denial });
  if (verdict === 'link') throw new PrivateFolderError('link', dir, { cause: denial });
  if (verdict === 'owner-unreadable') throw new PrivateFolderError('owner-unreadable', entry, { cause: denial });
  throw denial;
}

/* The entries of `dir` named in `names` that exist. A link lstat reports among
 * them is refused: Get-Acl would read its target's owner, not its own. lstat
 * follows a junction that leads to a volume name, so the owner read that runs
 * next refuses that one (`OWNERS_SCRIPT`). Such a junction whose target is
 * missing makes lstat report ENOENT while `dir` still lists its name, and the
 * account that made it can make the target appear later, so it is refused as
 * a link too. Only a name `dir` no longer lists counts as absent. An entry
 * whose lstat Windows denies is refused by `dir`'s owner
 * (`refuseDeniedEntry`), and so is a missing entry in a `dir` whose listing
 * Windows denies. That refusal names `dir`, since the entry is gone. */
async function presentEntries(dir: string, names: readonly string[]): Promise<string[]> {
  const present: string[] = [];
  for (const name of names) {
    const entry = path.join(dir, name);
    let seen: fs.Stats;
    try {
      seen = fs.lstatSync(entry);
    } catch (err) {
      if (deniedOnWindows(err)) await refuseDeniedEntry(dir, entry, err);
      if (errorCode(err) !== 'ENOENT') throw err;
      let listed: boolean;
      try {
        listed = listsName(dir, name);
      } catch (listing) {
        if (deniedOnWindows(listing)) await refuseDeniedEntry(dir, dir, listing);
        throw listing;
      }
      if (listed) throw new PrivateFolderError('link', entry);
      continue;
    }
    if (seen.isSymbolicLink()) throw new PrivateFolderError('link', entry);
    present.push(entry);
  }
  return present;
}

/* Whether `entry` exists as a regular file, never following a link. A name
 * below something that is not a folder, such as a marker name below a config
 * that is a file, holds none (ENOTDIR). */
function isRegularFile(entry: string): boolean {
  try {
    return fs.lstatSync(entry, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch (err) {
    if (errorCode(err) === 'ENOTDIR') return false;
    throw err;
  }
}

/* After the list closed `dir`: each of `entries` is made when missing and its
 * owner read again. Another account may have made one between the first owner
 * read and the apply, and a handle it opened while the folder was open keeps
 * its right to add entries after the list. Making each entry now takes its name
 * before any such handle can. mkdir reports EEXIST for whatever holds a name,
 * so each entry must then lstat as a real folder, or it is refused as
 * `not-a-folder`. A grant to another account placed on one of them, such as an
 * inheritable one on `config` that would reach every file Claude Code writes
 * there, is removed (`removeGrantsToOthers`), or the entry is refused as
 * `access-list`. Each of `alsoRead` that
 * exists as a regular file has its owner read in the same run, and its verdict
 * is returned. */
async function checkEntriesAfterList(dir: string, entries: readonly string[], alsoRead: readonly string[], beforeRepair: () => void): Promise<ReadonlyMap<string, OwnerVerdict>> {
  const made = entries.map((name) => path.join(dir, name));
  for (const entry of made) mkdirIfMissing(entry);
  const present = await presentEntries(dir, entries);
  const files = alsoRead.filter(isRegularFile);
  const read = new Map<string, OwnerVerdict>();
  if (present.length + files.length > 0) {
    let owners: WindowsSecurity;
    try {
      owners = await readWindowsOwners([...present, ...files]);
    } catch (err) {
      throw new PrivateFolderError('access-list', dir, { cause: err });
    }
    const verdicts = verdictsOf(owners);
    const refused = firstRefused(present, verdicts.slice(0, present.length));
    if (refused !== null) throw new PrivateFolderError(refused.refusal, refused.entry);
    const granting = present.filter((entry) => owners.grantingOthers.has(entry));
    if (granting.length > 0) {
      // An explicit grant on config can come back independently of its
      // parent's ACL. Make both receipts unusable before removing the grant.
      beforeRepair();
      for (const [index, file] of files.entries()) {
        if (verdicts[present.length + index] === 'accepted' && (await isOwnMarker(file, WINDOWS_MARKER))) {
          fs.unlinkSync(file);
        }
      }
    }
    const unchanged = await removeGrantsToOthers(granting, [...present, ...files], owners);
    if (unchanged !== null) throw new PrivateFolderError('access-list', unchanged.entry, { cause: unchanged.err });
    files.forEach((file, index) => {
      const verdict = verdicts[present.length + index];
      if (verdict !== 'gone') read.set(file, verdict);
    });
  }
  const notAFolder = made.find((entry) => !(fs.lstatSync(entry, { throwIfNoEntry: false })?.isDirectory() ?? false));
  if (notAFolder !== undefined) throw new PrivateFolderError('not-a-folder', notAFolder);
  return read;
}

/** What `restrictToOwnerOnWindows` found. `ownershipRecorded` is false on a
 *  volume that keeps no access lists or records no owner, where an owner
 *  comparison below the folder means nothing. `closedThisRun` is true when
 *  icacls applied the list in this run. */
export interface WindowsListedFolder extends PinnedFolder {
  /** The verdict on each of `alsoRead` that exists, read once the list is on. */
  ownersAfterList: ReadonlyMap<string, OwnerVerdict>;
  /** Publish the root receipt only once the dependent walk also succeeds. */
  recordChecked?: () => void;
}

const USED_AS_IT_IS: WindowsListedFolder = { ownershipRecorded: false, closedThisRun: false, ownersAfterList: NOTHING_READ };

/** Make `dir` owner-only on Windows, after checking who owns it and each of
 *  `entries` that exists inside it. A link among those, `dir` included, is
 *  refused before any owner is judged, as the owner read or lstat finds it,
 *  and so is an owner other than the user, Administrators or SYSTEM
 *  (`isAcceptedOwner`), and an owner Windows would not show the user. A folder
 *  whose own owner is refused is used as it is, with a warning, only on a
 *  volume that records no owner (`recordsNoOwner`). Once the list is on, each
 *  of `entries`, folders the caller uses, is made when missing and checked
 *  again, and the owners of `alsoRead` are read in that same run
 *  (`checkEntriesAfterList`). The list replaces the folder's own list whole
 *  (`applyOwnerOnlyList`): every grant to another account goes, OWNER RIGHTS
 *  included, whoever added it, and only the folder's own plain deny entries
 *  stay (`ownerOnlySddl`). A grant to another account placed on one of
 *  `entries` is removed too (`checkEntriesAfterList`). Runs on every use:
 *  inheritance can come back, or a grant be added, between tasks. A list that
 *  already is owner-only, on a folder whose marker shows that a whole apply
 *  finished, is left alone: applying it again makes Windows rewrite every
 *  entry below, every task checkout included. The marker's owner is read with
 *  the folder's, and it counts only as the user's, Administrators' or SYSTEM's
 *  (`ownerOnlyMarkerMatches`). A volume with no access lists is used as it is,
 *  with a warning. Its asynchronous completion gates checkout. A credential
 *  import verifies the applied list before publishing any data. */
export async function restrictToOwnerOnWindows(
  dir: string,
  { platform = process.platform, entries = [], alsoRead = [], verifyList = false, deferMarker = false }: PlatformOption & { entries?: readonly string[]; alsoRead?: readonly string[]; verifyList?: boolean; deferMarker?: boolean } = {},
): Promise<WindowsListedFolder> {
  if (platform !== 'win32') return { ownershipRecorded: true, closedThisRun: false, ownersAfterList: NOTHING_READ };
  const checked = [dir, ...(await presentEntries(dir, entries))];
  const markers = ownerOnlyMarkerFiles(dir);
  let owners: WindowsOwners;
  try {
    owners = await readWindowsOwners([...checked, ...markers]);
  } catch (err) {
    if (await usedWithoutAccessLists(dir)) return USED_AS_IT_IS;
    throw new PrivateFolderError('access-list', dir, { cause: err });
  }
  const verdicts = verdictsOf(owners);
  // Refused whoever owns what it leads to, on a volume that records no owner too.
  const link = checked.find((_, index) => verdicts[index] === 'link');
  if (link !== undefined) throw new PrivateFolderError('link', link);
  const [folderOwner] = owners.owners;
  if (verdicts[0] === 'another-owner' && folderOwner.kind === 'owner') {
    if (await recordsNoOwner(dir, folderOwner.sid)) return USED_AS_IT_IS;
    throw new PrivateFolderError('another-owner', dir);
  }
  const refused = firstRefused(checked, verdicts.slice(0, checked.length));
  if (refused !== null) throw new PrivateFolderError(refused.refusal, refused.entry);
  const ownMarkers = markers.filter((_, index) => verdicts[checked.length + index] === 'accepted');
  // A concurrent repair can remove the receipt while icacls reads the
  // newly private ACL. Its descendant checks might still be pending.
  const stillChecked = () => ownerOnlyMarkerMatches(dir, ownMarkers);
  const applies = !(stillChecked() && (await aclIsOwnerOnly(dir, owners.user)) && stillChecked());
  let recordChecked: (() => void) | undefined;
  const invalidate = () => {
    if (recordChecked) return;
    const identity = folderIdentity(dir);
    for (const marker of ownMarkers) if (isRegularFile(marker)) fs.unlinkSync(marker);
    recordChecked = () => recordOwnerOnlyMarker(dir, identity);
  };
  if (applies) {
    invalidate();
    try {
      await applyOwnerOnlyList(dir, owners.user);
    } catch (err) {
      if (await usedWithoutAccessLists(dir)) return USED_AS_IT_IS;
      throw new PrivateFolderError('access-list', dir, { cause: err });
    }
    if (verifyList && !(await aclIsOwnerOnly(dir, owners.user))) throw new PrivateFolderError('access-list', dir);
  }
  const ownersAfterList = await checkEntriesAfterList(dir, entries, alsoRead, invalidate);
  if (!recordChecked && !stillChecked()) throw new ChangedWhileChecked(dir);
  const listed = { ownershipRecorded: true, closedThisRun: recordChecked !== undefined, ownersAfterList };
  if (recordChecked && deferMarker) return { ...listed, recordChecked };
  recordChecked?.();
  return listed;
}

/** Give a Cowork home whose real path is outside the user's profile, such as
 *  one a link moves to another drive, the owner-only list, as anton gives a
 *  linked `~/.anton`. Inside the profile, the profile's own list already admits
 *  only the user, SYSTEM and Administrators, so no other account can have put
 *  anything there. A home another account owns is refused, as POSIX's pin
 *  refuses one, and the pin refuses it from then on (`pinPrivateDir`). Once the
 *  list is on and verified, the whole home is walked once (`walkHomeOnWindows`),
 *  and a home that holds an entry another account owns, a junction or symbolic
 *  link of another account's included, is refused, naming those entries: the
 *  sidecar's start refuses it (`startRefusalOfHome`), and its pins go on. A
 *  credential import verifies the list before writing.
 *  The boot pass does the walk. From the moment the boot pass starts on the
 *  home until its walk has judged the home's `uv`, the sidecar's start waits
 *  for that verdict (`toolEnvironmentRefusal`). A boot pass that stops before
 *  its walk judges `uv`, as when the list apply or the listing fails, settles
 *  that wait at once and warns that `uv` stays unjudged
 *  (`toolEnvironmentUnjudgedOnWindows`). Where Windows
 *  won't run the owner read at all, as where AppLocker blocks PowerShell
 *  (`ownerReadsCannotRun`), the home is used as Cowork uses a volume with no
 *  access lists: with one warning, no list and no walk, and its files are read
 *  and written as they are (`readOwnFileSync`). `profile` is a parameter only
 *  so tests can name one. */
export async function restrictHomeOutsideProfile(
  home: string,
  { platform = process.platform, profile = os.homedir(), beforeImport = false }: PlatformOption & { profile?: string; beforeImport?: boolean } = {},
): Promise<void> {
  if (platform !== 'win32') return;
  const real = fs.realpathSync.native(home);
  if (isInsideFolder(fs.realpathSync.native(profile), real)) return;
  if (ownerReadsUnavailable) {
    if (beforeImport) throw new PrivateFolderError('access-list', real);
    return;
  }
  // Set before the first await, so the sidecar's start, which reads it, never runs ahead of it.
  if (!beforeImport) holdUiCache(real);
  const verdictMade = beforeImport ? null : expectToolEnvironmentVerdict(real);
  try {
    let listed: WindowsListedFolder;
    try {
      listed = await restrictToOwnerOnWindows(real, { platform, verifyList: true, deferMarker: true, alsoRead: beforeImport ? [] : homePassMarkers(real) });
    } catch (err) {
      if (!beforeImport && err instanceof PrivateFolderError && err.refusal === 'access-list' && ownerReadsCannotRun()) return;
      if (!beforeImport && !(err instanceof PrivateFolderError && err.refusal === 'another-owner')) toolEnvironmentUnjudgedOnWindows(real, err);
      throw err;
    }
    if (beforeImport && !listed.ownershipRecorded) throw new PrivateFolderError('access-list', real);
    // When the import tightened a reopened home, a previous walk marker is stale.
    // Run the new walk now so the subsequent boot cannot mistake it for complete.
    if (!beforeImport || (listed.closedThisRun && homePassMarkers(real).some(isRegularFile))) {
      await walkHomeOnWindows(real, listed);
    }
  } catch (err) {
    if ((!beforeImport || (err instanceof PrivateFolderError && err.refusal === 'another-owner')) && !(err instanceof PrivateFolderError && err.refusal === 'another-owner-in-home')) {
      const refusal = err instanceof PrivateFolderError ? err : new PrivateFolderError('access-list', real, { cause: err });
      recordRefusedHome(real, refusal);
      throw refusal;
    }
    throw err;
  } finally {
    verdictMade?.();
  }
}

/* The warning that the home's `uv` stays though whether another account can
 * write it is not proven (the proven-exposure test, `provenExposure`), naming
 * `entry`, by its path under `home`: the first entry there it could not read,
 * or `uv` itself. POSIX's pass and the Windows walk give the same one. */
function warnToolEnvironmentNotProven(home: string, entry: string, err?: unknown): void {
  diagnostic(LOGGER, 'WARNING', 'private_files_kept_a_tool_environment_it_could_not_read_all_of', '[private-files] kept the sidecar’s tool environment, though it could not read all of it to tell whether another account could write it', { entry: path.relative(home, entry) }, ...(err === undefined ? [] : [err]));
}

/* On Windows, a boot step that stops before its walk judges the home's `uv`,
 * as when the list apply or the listing of the home fails, leaves `uv`
 * unjudged. Its consumers remain blocked. Warn if `uv` exists. The next
 * launch walks again. */
function toolEnvironmentUnjudgedOnWindows(home: string, err: unknown): void {
  const tools = path.join(home, TOOLS_DIR);
  let present = true;
  try {
    present = fs.lstatSync(tools, { throwIfNoEntry: false }) !== undefined;
  } catch {
    // It may be there: say so.
  }
  if (present) warnToolEnvironmentNotProven(home, tools, err);
}

/* The incomplete-walk warning, the same for every way the walk can stop. */
function homeWalkIncomplete(err: unknown): void {
  diagnostic(LOGGER, 'WARNING', 'private_files_could_not_check_every_entry_in_a_home', '[private-files] could not check who owns every entry in a home outside the profile; it is checked again at the next launch', err);
}

/*
 * The Windows form of the home pass, for a home outside the profile, once its
 * owner-only list is on and verified, behind the home pass's own marker
 * (`PRIVATE_MODES_MARKER`). A marker counts only as `windowsMarker` judges it,
 * from the owner read that ran after the list, and only when this run found
 * the list already on (`closedThisRun` false). A home whose marker counts, or
 * whose walk has just finished, is recorded as walked (`homesWalked`), and a
 * file in it is then read without an owner read of its own (`readOwnFileSync`).
 *
 * Node lists every entry outside the checkouts folders (`coding` under each
 * store root), and lists those folders without entering them
 * (`listTreeOnWindows`, which never enters a junction or symbolic link, and
 * hands each path to Windows with `\\?\`). Right after that listing, before
 * the owner read of the rest, which is slow, the home's `uv`, the sidecar's
 * tool environment outside prod, is removed on proven exposure
 * (`toolEnvironmentExposedOnWindows`), and its OTA UI cache always, and the
 * installer and the next update check build them again (`discardOnWindows`):
 * under an older build the drive's inherited list could let other accounts
 * change those files in place, which no owner shows. A `uv` that exposure
 * isn't proven for stays, and is judged like the rest, from the owner reads
 * that judgment made, so its entries are read once. A removal that fails leaves the
 * walk incomplete, so the next launch walks again, and holds what is left for
 * the rest of this launch (`HomeHold`): the sidecar's start refuses a `uv` it
 * could not remove, naming it (`toolEnvironmentRefusal`), and the window
 * serves its bundled renderer instead of a UI cache it could not remove
 * (`uiCacheIsHeld`). The sidecar's start, the install
 * check and the UI cache wait for this walk (`holdForHomePass`) for at most
 * three minutes. The owner read of a large `uv` can take longer, so the start
 * and the install check then wait for this walk's verdict on `uv` alone
 * (`expectToolEnvironmentVerdict`), for at most three minutes more, and refuse
 * past that with `tool-environment-unchecked`: they never run from a `uv` the
 * walk has not judged. Then one
 * PowerShell run reads the owner of every other entry listed, CLM-safe, with a
 * time limit that grows with the number of entries (`readWindowsOwners`), and
 * a second one reads the owner of each junction and symbolic link itself,
 * without following it (`readLinkOwners`) (`judgeOnWindows`). Every entry that is not shown to be the user's is
 * recorded by its identity, so a read of it reads as none while its name
 * still holds it (`readOwnFileSync`), and, for an account root, so that root
 * is refused (`createPrivateAccountRoot`), as POSIX's pin refuses one. Then:
 * - an entry whose owner is not the user's, Administrators' or SYSTEM's, or
 *   whose owner Windows won't show the user, is left where it is, never
 *   entered or changed, and named. One on another volume is left as it is;
 * - a junction or symbolic link is judged by its own owner, wherever it
 *   leads: the user's own, such as cowork-server's skill links below
 *   `projects/<project>/skills` or a package manager's junctions in a Code
 *   workspace, stays, and another account's is named;
 * - a grant to another account placed on any other entry on the home's
 *   volume, which the home's own list doesn't replace, is removed from that
 *   entry's list (`removeGrantsToOthers`).
 * When it names any entry, those entries are recorded
 * (`recordForeignEntries`) as soon as the store roots are judged, so the
 * sidecar's start refuses the home when they are judged before it stops
 * waiting for the walk. The refusal
 * names every such entry, up to `NAMED_ENTRIES_CAP`, with their count, and this
 * rejects. The home's `.moved-aside`, where an earlier build moved such
 * entries, is judged itself but never entered. A walk that can't finish
 * writes no marker, says so, and runs again at the next launch; the per-entry
 * records from its owner read still stand. One whose listing fails has not
 * judged `uv`, so it also warns that `uv` stays unjudged
 * (`toolEnvironmentUnjudgedOnWindows`).
 */
async function walkHomeOnWindows(home: string, { ownershipRecorded, closedThisRun, ownersAfterList, recordChecked }: WindowsListedFolder): Promise<void> {
  // A volume that records no owner reports the same one for every entry, and has no links.
  if (!ownershipRecorded || (!closedThisRun && (await windowsMarker(homePassMarkers(home), ownersAfterList, true)).kind === 'counts')) {
    homesWalked.add(home);
    releaseUiCache(home);
    return;
  }
  const movedAside = path.join(home, MOVED_ASIDE_DIR);
  const listing = await listTreeOnWindows(home, true, { notEntered: (folder) => folder === movedAside || isCheckoutsFolder(home, folder), collect: true });
  if (listing.kind !== 'listed') {
    const err = listing.kind === 'failed' ? listing.err : new PrivateFolderError(listing.refusal, listing.entry);
    toolEnvironmentUnjudgedOnWindows(home, err);
    homeWalkIncomplete(err);
    throw new PrivateFolderError('access-list', home, { cause: err });
  }
  const walk: HomeWalkOnWindows = { home, foreign: [], failure: null };

  let cleanupFailure: unknown;
  const discarded = [path.join(home, UI_CACHE_DIR)];
  const tools = await toolEnvironmentExposedOnWindows(home, listing);
  if (tools.exposed) discarded.unshift(path.join(home, TOOLS_DIR));
  for (const dir of discarded) {
    try {
      await discardOnWindows(dir, listing);
      if (path.basename(dir) === UI_CACHE_DIR) releaseUiCache(home);
    } catch (err) {
      cleanupFailure ??= err;
      // The sidecar must not start from that `uv`, nor the window serve that cache, for the rest of this launch.
      if (path.basename(dir) === TOOLS_DIR) recordStartRefusal(home, (hold) => { hold.toolEnvironment = new PrivateFolderError('cannot-remove-shared-folder', dir, { cause: err }); });
      else holdHome(home, (hold) => { hold.uiCacheHeld = true; });
    }
  }
  // What a removal that failed left is judged with the rest.
  const left = (entry: string) => !discarded.some((dir) => isInsideFolder(dir, entry)) || fs.lstatSync(entry, { throwIfNoEntry: false }) !== undefined;
  // A `uv` it kept is judged from the owner reads its judgment made, not read again.
  const keptToolsRead = tools.exposed ? null : tools.read;
  const elsewhere = (entry: string) => left(entry) && (keptToolsRead === null || !isInsideFolder(path.join(home, TOOLS_DIR), entry));
  await judgeOnWindows(walk, listing.entries.filter(elsewhere), listing.unchecked.filter(({ entry }) => elsewhere(entry)), listing.onAnotherVolume);
  if (keptToolsRead !== null) await judgeOnWindows(walk, keptToolsRead.entries, keptToolsRead.unchecked, listing.onAnotherVolume, { known: keptToolsRead });
  const foreign = walk.foreign.length > 0 ? recordForeignEntriesOnWindows(walk) : null;
  // A failed inspection or repair also blocks metadata readers and writers.
  // Do not let a simultaneous sidecar-only refusal mask that failure.
  if (walk.failure !== null) {
    homeWalkIncomplete(walk.failure);
    throw new PrivateFolderError('access-list', home, { cause: walk.failure });
  }
  if (foreign) throw foreign;
  if (cleanupFailure || tools.unchecked) return homeWalkIncomplete(cleanupFailure ?? holdOfHome(home)?.toolEnvironment);
  try {
    // Every entry has just been checked, any file at a marker name included.
    await writeMarker(home, PRIVATE_MODES_MARKER, WINDOWS_MARKER);
    recordChecked?.();
    homesWalked.add(home);
  } catch (err) {
    homeWalkIncomplete(err);
  }
}

/* One run of the Windows home walk (`walkHomeOnWindows`): the home, the
 * entries another account owns that it names, and the first error that keeps
 * it from finishing. */
interface HomeWalkOnWindows {
  home: string;
  foreign: string[];
  failure: unknown;
}

/* Whether `entry` is a checkouts folder of `home`: `coding` directly under one
 * of its store roots, the home itself or an account's or organization's root. */
function isCheckoutsFolder(home: string, entry: string): boolean {
  const parts = path.relative(home, entry).split(path.sep);
  let role: FolderRole = 'store-root';
  for (const part of parts.slice(0, -1)) role = childRole(role, part.toLowerCase());
  return holdsCheckouts(role, parts[parts.length - 1].toLowerCase());
}

/* The refusal of a Windows home whose walk found entries another account
 * owns: recorded, so the sidecar's start refuses the home
 * (`recordForeignEntries`), logged, and returned to the caller. */
function recordForeignEntriesOnWindows(walk: HomeWalkOnWindows): PrivateFolderError {
  const err = foreignEntriesRefusal(walk.foreign);
  recordForeignEntries(walk.home, err);
  logForeignEntries(walk.foreign, walk.home);
  return err;
}

/* One owner read of `entries`, and one of each junction and symbolic link
 * among them or in `unchecked`, what the listing found but did not hand the
 * owner read, by the link's own owner (`readLinkOwners`), as
 * `walkHomeOnWindows` says. Each entry that is not shown to be the user's,
 * Administrators' or SYSTEM's is named in `walk.foreign`, unless it sits on
 * another volume and is no link, or sits below an entry already named. A
 * grant to another account placed on any other entry, on the home's volume,
 * is removed (`removeGrantsToOthers`); an entry whose list can't be changed
 * is the walk's failure, so the walk writes no marker and runs again at the
 * next launch, unless SYSTEM or Administrators own it and Windows won't let
 * the user change it, which is passed over with a warning. With `known`, the owner reads the
 * judgment of the home's `uv` made of exactly `entries` and `unchecked`
 * (`ToolEnvironmentRead`), it reads nothing again. Resolves false when Windows can't report the owners, with the
 * failure in `walk.failure`, so the walk writes no marker: having named
 * nothing when the owner read fails, and, when only the link owner read
 * fails, having named what the owner read found and left the links
 * unjudged. */
async function judgeOnWindows(walk: HomeWalkOnWindows, entries: readonly string[], unchecked: readonly RefusedEntry[], onAnotherVolume: ReadonlySet<string>, { known }: { known?: ToolEnvironmentRead } = {}): Promise<boolean> {
  let owners: WindowsSecurity | null;
  let verdicts: (OwnerVerdict | 'gone')[];
  try {
    owners = known?.owners ?? (entries.length === 0 ? null : await readWindowsOwners(entries));
    verdicts = owners === null ? [] : verdictsOf(owners);
  } catch (err) {
    walk.failure ??= err;
    return false;
  }
  const links = [...unchecked.filter(({ refusal }) => refusal === 'link').map(({ entry }) => entry), ...entries.filter((_, index) => verdicts[index] === 'link')];
  let linkVerdicts: (OwnerVerdict | 'gone')[] | null;
  try {
    linkVerdicts = known !== undefined ? verdictsOf(known.linkOwners) : links.length === 0 ? [] : verdictsOf(await readLinkOwners(links));
  } catch (err) {
    walk.failure ??= err;
    linkVerdicts = null;
  }
  const notTheUsers: RefusedEntry[] = unchecked.filter(({ refusal }) => refusal !== 'link');
  const judge = (entry: string, verdict: OwnerVerdict | 'gone') => {
    if (verdict === 'another-owner' || verdict === 'owner-unreadable') notTheUsers.push({ refusal: verdict, entry });
    else judgedNotTheUsers.delete(entry);
  };
  entries.forEach((entry, index) => {
    if (verdicts[index] !== 'link') judge(entry, verdicts[index]);
  });
  if (linkVerdicts !== null) {
    for (const [index, entry] of links.entries()) judge(entry, linkVerdicts[index]);
  }
  for (const { entry } of notTheUsers) {
    let identity: string | null;
    try {
      identity = entryIdentity(entry);
    } catch {
      identity = null;
    }
    if (identity === null) continue;
    judgedNotTheUsers.set(entry, identity);
    const accounts = path.join(walk.home, ACCOUNTS_DIR);
    if (path.win32.relative(accounts, entry) === '' || path.win32.relative(accounts, path.dirname(entry)) === '') {
      accountRootsNotTheUsers.set(entry, identity);
    }
  }
  // Shorter paths first, so a folder is named before anything below it would be. A link is judged as itself, wherever it leads.
  const named = notTheUsers
    .filter(({ entry }) => links.includes(entry) || !onAnotherVolume.has(entry))
    .map(({ entry }) => entry)
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  for (const entry of named) {
    if (!walk.foreign.some((above) => isInsideFolder(above, entry))) walk.foreign.push(entry);
  }
  if (owners !== null) {
    const granting = entries.filter((entry, index) => verdicts[index] === 'accepted' && owners.grantingOthers.has(entry) && !onAnotherVolume.has(entry) && !walk.foreign.some((above) => isInsideFolder(above, entry)));
    const unchanged = await removeGrantsToOthers(granting, entries, owners);
    if (unchanged !== null) walk.failure ??= unchanged.err;
  }
  return linkVerdicts !== null;
}

/* Whether another account can write the home's `uv`, the sidecar's tool
 * environment, or could under an older build, by what the walk's `listing`
 * holds: proven exposure, as POSIX judges `uv` (`judgeToolEnvironment`), in
 * Windows' terms, cheapest evidence first. First one owner read of the
 * home's folder above and `uv` itself: under an older build the home took
 * its list from that folder, so when that folder passes a write grant to
 * another account down (`ListGrants.passesDownWrite`) and `uv` isn't
 * protected from its folder's list, that account could change `uv`'s files
 * in place, which no owner shows. Otherwise one owner read of every entry in
 * `uv`, and one of each junction and symbolic link there by its own owner
 * (`readLinkOwners`): an entry another account owns, or whose own list lets
 * another account write it (`ListGrants.othersWrite`), is exposure. An entry
 * whose owner or list it can't read, or an owner read that fails, is not
 * proven, and so is the first evidence when `uv` takes its list from its
 * folder and it can't read the folder above's. Then `uv` stays, with a warning,
 * as POSIX keeps one it could not read all of, and the walk judges its
 * entries with the rest. A `uv` that is a link is judged with the rest too,
 * by its own owner. The walk judges a `uv` this keeps from the owner reads
 * this made (`ToolEnvironmentRead`), so the slowest part of a first walk runs
 * once. */
async function toolEnvironmentExposedOnWindows(home: string, listing: Extract<TreeListing, { kind: 'listed' }>): Promise<ToolEnvironmentOnWindows> {
  const tools = path.join(home, TOOLS_DIR);
  if (!listing.entries.includes(tools)) return { exposed: false, read: null };
  let read: ToolEnvironmentRead | null = null;
  const notProven = (entry: string, err?: unknown): ToolEnvironmentOnWindows => {
    warnToolEnvironmentNotProven(home, entry, err);
    recordStartRefusal(home, (hold) => { hold.toolEnvironment = new PrivateFolderError('tool-environment-unchecked', tools, { cause: err }); });
    return { exposed: false, read, unchecked: true };
  };
  const above = path.dirname(home);
  let first: WindowsSecurity;
  try {
    first = await readWindowsOwners([above, tools]);
  } catch (err) {
    return notProven(tools, err);
  }
  const aboveList = first.lists.get(above);
  const toolsList = first.lists.get(tools);
  if (aboveList?.passesDownWrite && toolsList?.protected === false) return { exposed: true, read: null };
  /* `uv` takes its list from its folder, and the folder above's list, which
   * says what it passes down, can't be read. One of `uv`'s own that can't be
   * read is not proven below, where `uv` is read as an entry of its own. */
  const firstNotProven = toolsList?.protected === false && (aboveList === undefined || aboveList.othersWrite === 'unknown');
  const entries = listing.entries.filter((entry) => isInsideFolder(tools, entry));
  const unchecked = listing.unchecked.filter(({ entry }) => isInsideFolder(tools, entry));
  const links = unchecked.filter(({ refusal }) => refusal === 'link').map(({ entry }) => entry);
  let owners: WindowsSecurity;
  let linkOwners: WindowsOwners;
  try {
    owners = await readWindowsOwners(entries);
    const verdicts = verdictsOf(owners);
    linkOwners = await readLinkOwners([...links, ...entries.filter((_, index) => verdicts[index] === 'link')]);
  } catch (err) {
    return notProven(tools, err);
  }
  read = { entries, unchecked, owners, linkOwners };
  const verdicts = verdictsOf(owners);
  const linkVerdicts = verdictsOf(linkOwners);
  if (verdicts.includes('another-owner') || linkVerdicts.includes('another-owner')) return { exposed: true, read };
  if (entries.some((entry) => owners.lists.get(entry)?.othersWrite === 'some')) return { exposed: true, read };
  const unread = entries.find((entry, index) => verdicts[index] === 'owner-unreadable' || (verdicts[index] === 'accepted' && owners.lists.get(entry)?.othersWrite !== 'none'));
  const unreadLink = linkOwners.owners.findIndex((_, index) => linkVerdicts[index] === 'owner-unreadable');
  if (unread !== undefined) return notProven(unread);
  if (unreadLink >= 0) return notProven([...links, ...entries.filter((_, index) => verdicts[index] === 'link')][unreadLink]);
  return firstNotProven ? notProven(tools) : { exposed: false, read };
}

/* The owner reads `toolEnvironmentExposedOnWindows` made of every entry in
 * the home's `uv`, `uv` itself included: `entries`, and `unchecked`, what the
 * listing found there but did not hand the owner read, by `owners`, and each
 * junction and symbolic link among them by `linkOwners`, in the order
 * `judgeOnWindows` asks for them. Neither read names the home itself, as the
 * walk's read of the rest doesn't, so each entry's grants count the same way
 * in both (`grantingOthersOf`). */
interface ToolEnvironmentRead {
  entries: string[];
  unchecked: RefusedEntry[];
  owners: WindowsSecurity;
  linkOwners: WindowsOwners;
}

/* What `toolEnvironmentExposedOnWindows` found: whether another account can
 * write the home's `uv`, and the owner reads it made of the entries there,
 * or null where it made none. */
interface ToolEnvironmentOnWindows {
  unchecked?: boolean;
  exposed: boolean;
  read: ToolEnvironmentRead | null;
}

/* Remove only the entries the walk inventoried on the home's volume. Listing
 * puts parents before their children. Junctions have no inventoried children,
 * and rmdir on a nonempty or newly mounted directory fails without descending. */
async function discardOnWindows(dir: string, listing: Extract<TreeListing, { kind: 'listed' }>): Promise<void> {
  if ([...listing.onAnotherVolume].some((entry) => isInsideFolder(dir, entry))) {
    throw new Error(`Leaving mounted data in ${dir}`);
  }
  const links = listing.unchecked.filter(({ refusal }) => refusal === 'link').map(({ entry }) => entry);
  const entries = [...listing.entries, ...links].filter((entry) => isInsideFolder(dir, entry)).reverse();
  for (const entry of entries) {
    const seen = await lstatIfPresent(entry);
    if (!seen) continue;
    if (seen.isDirectory()) await fs.promises.rmdir(entry);
    else await fs.promises.unlink(entry);
  }
}

/**
 * Replace `file`, a file Cowork keeps in a home or an account root, with
 * `content`, synchronously. The content goes to a new 0600 file beside it,
 * created exclusively, which is then renamed over the name, so it never
 * writes into the file that was there. A file another account planted while
 * an older build left the folder open, or a second name another account made
 * to the user's file, keeps what it held and receives nothing the user writes.
 * The temp file is removed when the rename fails. The callers that can wait
 * for a Windows lock to clear use `writeEnvFileAtomic`. `mode` is the new
 * file's, 0600 unless a caller keeps an executable's owner bits. The pass's
 * rewrite reaches `file` through its folder's `/.vol` path
 * (`rewriteAsSingleName`); before macOS 27, a temp name the kernel would cut
 * short there fails with ENAMETOOLONG before anything is written
 * (`throwIfPastPathMax`). At a file at or below the top of a FUSE mount
 * another account made, on Linux, and at one in a home this process refused,
 * on Windows one outside the profile that another account owns, it writes
 * nothing and throws, before any lookup there (`refusalOfFileAt`), since
 * that account would get what is written: `others-fuse-mount` for such a
 * mount, `another-owner` for such a home.
 */
export function writePrivateFileSync(file: string, content: string | Buffer, mode = OWNER_READ_WRITE): void {
  throwIfFileRefused(file);
  const temporary = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  throwIfPastPathMax(path.dirname(temporary), path.basename(temporary));
  writeNewFile(temporary, content, mode);
  try {
    fs.renameSync(temporary, file);
  } catch (err) {
    fs.rmSync(temporary, { force: true });
    throw err;
  }
}

/** A file under fixed home subdirectories. Reject a redirected parent before
 * creating its children, and do not read a redirected or shared leaf. */
export function checkedHomeFile(home: string, parts: readonly string[], name: string, create: boolean): string | null {
  const refused = startRefusalOfHome(home);
  if (refused !== null) throw refused;
  let dir = home;
  for (const part of [...parts, name]) {
    if (!part || part === '.' || part === '..' || part !== path.basename(part)) throw new Error('Expected one file name');
  }
  for (const part of parts) {
    const entry = path.join(dir, part);
    throwIfHomeRefused(entry);
    if (create) mkdirIfMissing(entry);
    const seen = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (!seen) return null;
    if (!seen.isDirectory()) throw new PrivateFolderError('link', entry);
    if (process.platform === 'win32' ? judgedNotTheUsersOnWindows(entry) : seen.uid !== currentUid() && folderRecordsOwners(dir)) {
      throw new PrivateFolderError('another-owner', entry);
    }
    dir = entry;
  }
  const file = path.join(dir, name);
  throwIfFileRefused(file);
  const seen = fs.lstatSync(file, { throwIfNoEntry: false });
  if (seen) {
    if (!seen.isFile() || seen.nlink !== 1) throw new PrivateFolderError('shared-settings-file', file);
    if (process.platform === 'win32' ? judgedNotTheUsersOnWindows(file) : seen.uid !== currentUid() && folderRecordsOwners(dir)) {
      throw new PrivateFolderError('another-owner', file);
    }
  }
  return file;
}

/** Use the same descriptor for verification and append. Opening a replacement
 * name cannot truncate or write anything before the identity check. */
export function appendPrivateLog(home: string, parts: readonly string[], name: string, line: string): void {
  const file = checkedHomeFile(home, parts, name, true);
  if (!file) throw new Error('Log directory is missing');
  const named = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  const create = named ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL;
  const fd = fs.openSync(file, openNoFollowFlags(fs.constants.O_WRONLY | fs.constants.O_APPEND | create), OWNER_READ_WRITE);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || (named && (named.ino !== opened.ino || named.dev !== opened.dev))) {
      throw new ChangedWhileChecked(file);
    }
    if (process.platform === 'win32' ? judgedNotTheUsersOnWindows(file) : opened.uid !== BigInt(currentUid()) && folderRecordsOwners(path.dirname(file))) {
      throw new PrivateFolderError('another-owner', file);
    }
    fs.writeFileSync(fd, line);
  } finally {
    fs.closeSync(fd);
  }
}

/** A failed exclusive create must never remove someone else's file. Once
 * open succeeds, even an interrupted write must clean up the partial copy. */
function writeNewFile(file: string, content: string | Buffer, mode: number): void {
  const fd = fs.openSync(file, 'wx', mode);
  try {
    try {
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    try { fs.rmSync(file, { force: true }); } catch { /* preserve the write error */ }
    throw err;
  }
}

/* Durable `.env` write for Windows: at sign-in finalize this runs while the old
 * server still holds the file open, which EPERM'd onboarding. The fix is the
 * temp-write-then-atomic-rename with retry: the write lands on a fresh,
 * unlocked path and only the rename contends with the lock. Two things matter:
 *   1. Atomic: a torn or failed write must never truncate `.env`, which holds
 *      the user's OTHER credentials and consent flags.
 *   2. mode 0o600 on the temp: it holds the full plaintext key and lives at
 *      that mode through every retry and any crash, so it must be owner-only
 *      from creation. The rename keeps that mode, so the target ends 0600
 *      whatever mode the file it replaced had. `mode` is accepted on Windows
 *      (it just has limited POSIX semantics) and the temp is unlocked, so it
 *      can't reintroduce the EPERM this write class hit.
 * Like `writePrivateFileSync`, it writes nothing, and throws
 * (`refusalOfFileAt`), at a file at or below the top of a FUSE mount another
 * account made (`others-fuse-mount`), or in a home this process refused
 * (`another-owner`). */
export async function writeEnvFileAtomic(
  targetPath: string,
  content: string,
  opts: { attempts?: number; baseDelayMs?: number } = {},
): Promise<void> {
  // Before the sweep below lists the folder.
  throwIfFileRefused(targetPath);
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  /* Sweep only STALE orphaned temps from a prior hard-kill / power-loss between
   * the write and the rename: they hold the full plaintext key, so they must
   * never linger. The age threshold is what lets this coexist with the random
   * suffix below: a concurrent writer's in-flight temp is fresh and spared, so
   * the sweep can't yank it out from under a live rename. */
  const STALE_TMP_MS = 5 * 60 * 1000;
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(`${base}.tmp-`)) continue;
      const p = path.join(dir, name);
      try {
        /* By its own lstat, which follows no link: a temp of this writer's is
         * always a plain file, and a link another account planted at such a
         * name, while an older build left the folder open, leads where that
         * account decides, as into its FUSE mount, whose daemon would answer
         * a look through it as it likes, or never. Such a link stays. */
        const seen = fs.lstatSync(p);
        if (seen.isFile() && now - seen.mtimeMs > STALE_TMP_MS) fs.rmSync(p, { force: true });
      } catch { /* best-effort: gone already or unreadable */ }
    }
  } catch { /* dir unreadable: nothing to sweep */ }
  // Random suffix (not pid alone) so two writers can never collide on the name.
  const tmpPath = path.join(dir, `${base}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  writeNewFile(tmpPath, content, OWNER_READ_WRITE);
  try {
    await retryOnTransientLock(() => fs.renameSync(tmpPath, targetPath), opts);
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* best-effort cleanup */ }
    throw err;
  }
}
