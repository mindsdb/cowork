import { diagnostic } from '../shared/diagnostics';
/*
 * The pre-migration copy of a store's SQLite database, from the desktop side.
 *
 * cowork-server copies the database to `<db>.pre-migration` before it runs a
 * migration that is pending, and at no other start. This module puts that copy
 * back when the start that took it fails, or when the updater rejects the build
 * it started, so the previous build meets a database it can open. It deletes
 * the copy once a start is accepted, at sign-out, and when a records delete
 * covers the store. The decisions are pure functions in update-logic.ts
 * (decideMigrationRestore, decideMigrationCleanup,
 * restoreRewritesCredentialClear); this module reads the facts they need and
 * does the file work.
 *
 * A restore renames the copy over the database, so it needs no room for
 * another copy, and it is crash-safe:
 *   1. It writes the store's pending credential clear marker again when the
 *      store had one at spawn or a sign-out marked it since, so a restore never
 *      brings back keys the user signed out of. It writes the store's records
 *      delete marker again, with the body it had, when the store had one at
 *      spawn, so a restore never brings back records Delete all deleted.
 *   2. It writes `<db>.pre-migration.restoring`, a small JSON record of the
 *      copy's identity, and flushes it and the folder. That file says a
 *      restore is owed.
 *   3. It deletes SQLite's `-journal`, `-wal` and `-shm` beside the database,
 *      because a hot journal left there is played back onto the restored file
 *      and corrupts it.
 *   4. It renames the copy over the database and flushes the folder.
 *   5. It deletes the record and flushes the folder.
 * While the server may still hold the database, a restore stops after step 2.
 * Before every spawn, a start that finds the record finishes the restore once
 * nothing holds the server's port: steps 3 to 5 while the copy with the
 * recorded identity is in place, or step 5 alone once the database carries
 * that identity, which means the rename happened. In every other case it
 * refuses to spawn, so no server opens a database a restore is still owed on.
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { CHANNELS } from './channels';
import { retryOnTransientLock } from './fs-retry';
import { refusalOfFileAt } from './private-files';
import {
  decideMigrationCleanup,
  decideMigrationRestore,
  restoreRewritesCredentialClear,
  type FileIdentity,
  type MigrationBackupFile,
  type MigrationCleanupMoment,
  type MigrationRestoreDecision,
  type MigrationRestoreFacts,
  type MigrationRestoreIntent,
  type MigrationRestoreKeepReason,
  type MigrationRestoreRefusal,
} from './update-logic';

/* The three files beside a store's database `<db>` that the backup uses.
   cowork-server's cowork/db/migration_backup.py mirrors these names: it writes
   `<db>.pre-migration` through `<db>.pre-migration.tmp`, and it leaves an older
   backup in place while `<db>.pre-migration.restoring` exists. A shell and a
   server from different releases meet in the field, so the names never change. */
export const MIGRATION_BACKUP_SUFFIX = '.pre-migration';
export const MIGRATION_BACKUP_TEMP_SUFFIX = '.pre-migration.tmp';
export const MIGRATION_RESTORE_INTENT_SUFFIX = '.pre-migration.restoring';

/** The database file inside a store, as cowork-server's default DATABASE_URI
 *  names it (cowork/common/settings/app_settings.py). */
export const STORE_DATABASE_FILE = 'cowork.db';

/* SQLite's companions of a database file. */
export const SQLITE_SIDE_FILE_SUFFIXES = ['-journal', '-wal', '-shm'] as const;

/* A restore on Windows can meet a handle that the server's python, an
   antivirus scan or the indexer still holds. Twelve tries 100 ms apart and
   widening wait about 6.6 s in all; fs-retry's default waits under one. */
export const RESTORE_LOCK_RETRY = { attempts: 12, baseDelayMs: 100 } as const;

/* The most of a restore intent that is read. A real one is under 100 bytes. */
const RESTORE_INTENT_MAX_BYTES = 4096;

/* Undefined on Windows, which has no symlink flag for open. */
const OPEN_NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;

export function migrationBackupPath(databasePath: string): string {
  return databasePath + MIGRATION_BACKUP_SUFFIX;
}

export function migrationBackupTempPath(databasePath: string): string {
  return databasePath + MIGRATION_BACKUP_TEMP_SUFFIX;
}

export function migrationRestoreIntentPath(databasePath: string): string {
  return databasePath + MIGRATION_RESTORE_INTENT_SUFFIX;
}

/** A store's pending credential clear, as pending-credential-clear.ts reports
 *  it (credentialClearState). That module imports this one for the sign-out
 *  cleanup, so the lookup is passed in. */
export interface CredentialClearState {
  /** The marker file cowork-server consumes at startup. */
  readonly markerPath: string;
  /** Whether the marker exists. */
  readonly marked: boolean;
  /** How many times this app run has marked the store. It never goes down. */
  readonly markSequence: number;
}

export type CredentialClearLookup = (storeRoot: string) => CredentialClearState;

/** A store's pending records delete, as pending-records-delete.ts reads it
 *  (recordsDeleteState): no marker, the marker and its body, or a marker that
 *  is there but could not be read. That module imports this one, so the
 *  lookup is passed in, as the credential clear's is. */
export type RecordsDeleteState =
  | { readonly kind: 'none' }
  | { readonly kind: 'pending'; readonly markerPath: string; readonly body: string }
  | { readonly kind: 'unreadable'; readonly markerPath: string };

export type RecordsDeleteLookup = (storeRoot: string) => RecordsDeleteState;

/** The database a spawn gives the server, and what a restore of it must put
 *  back beside it. */
export interface MigrationTarget {
  /** The SQLite file the server opens, as an absolute path. */
  readonly databasePath: string;
  /** The store's pending credential clear as it stood at spawn. */
  readonly credentialClearAtSpawn: CredentialClearState;
  /** The store's records delete marker as it stood at spawn. The server
   *  consumes it after it copies the database, so the copy still holds the
   *  records it deleted. */
  readonly recordsDeleteAtSpawn: RecordsDeleteState;
}

/** A target together with the copy that was there when its server was spawned. */
export interface MigrationSpawn extends MigrationTarget {
  /** The copy's identity just before the spawn, or null when there was none.
   *  A restore after this start puts back only a copy whose identity differs. */
  readonly copyAtSpawn: FileIdentity | null;
}

/* The file a SQLite URI names, or null for an in-memory database, a URI with a
   query string, a relative path or another kind of database. cowork-server
   takes no backup of any of those (cowork/db/session.py sqlite_database_file). */
function sqliteFileFromUri(uri: string): string | null {
  const match = /^sqlite(?:\+\w+)?:\/\/\/(.+)$/.exec(uri);
  if (!match) return null;
  const file = match[1];
  if (file === ':memory:' || file.includes('?') || !path.isAbsolute(file)) return null;
  return file;
}

/**
 * The SQLite file a spawn environment points the server at: DATABASE_URI when
 * it is set, else `cowork.db` in COWORK_HOME, else in cowork-server's own
 * default home, which is prod's (cowork/common/paths.py). Null when the
 * environment names another kind of database or a path that is not absolute,
 * which leaves that start with no restore.
 *
 * A DATABASE_URI that only the server's own dotenv chain sets is not seen
 * here. The path read here then has no backup from that start, so nothing is
 * restored.
 */
export function databasePathFromSpawnEnv(env: NodeJS.ProcessEnv): string | null {
  if (env.DATABASE_URI) return sqliteFileFromUri(env.DATABASE_URI);
  const home = env.COWORK_HOME || path.join(os.homedir(), CHANNELS.prod.homeDirName);
  const file = path.join(home, STORE_DATABASE_FILE);
  return path.isAbsolute(file) ? file : null;
}

/**
 * The restore target of a spawn, read from the environment it passes the
 * server. `credentialClearOf` is pending-credential-clear's
 * credentialClearState, and `recordsDeleteOf` is pending-records-delete's
 * recordsDeleteState.
 */
export function migrationTargetFromEnv(
  env: NodeJS.ProcessEnv,
  credentialClearOf: CredentialClearLookup,
  recordsDeleteOf: RecordsDeleteLookup,
): MigrationTarget | null {
  const databasePath = databasePathFromSpawnEnv(env);
  if (!databasePath) return null;
  const store = path.dirname(databasePath);
  return { databasePath, credentialClearAtSpawn: credentialClearOf(store), recordsDeleteAtSpawn: recordsDeleteOf(store) };
}

/** Why a restore the database needed did not happen. A refusal wrote nothing,
 *  except `server-not-stopped` after a wanted restore, which wrote steps 1 and
 *  2 so that the next spawn finishes it. A step names the write that failed,
 *  and the steps before it are done. */
export type MigrationRestoreFailure =
  | MigrationRestoreRefusal
  | 'inspect'
  | 'marker'
  | 'intent'
  | 'side-files'
  | 'replace'
  | 'intent-removal';

export type MigrationRestoreResult =
  | { readonly status: 'restored' }
  | { readonly status: 'not-needed'; readonly reason: MigrationRestoreKeepReason }
  | { readonly status: 'failed'; readonly reason: MigrationRestoreFailure; readonly error?: string };

export type MigrationCleanupResult =
  | { readonly status: 'discarded' }
  | { readonly status: 'kept'; readonly reason: 'held' | 'restore-intent' }
  | { readonly status: 'failed'; readonly error: string };

/* Throws why nothing is looked up, written, renamed or removed beside the
   database at `databasePath`, before any lookup there: a name this module
   uses there, or `marker`, the pending credential clear marker a restore
   writes again, is refused by the check every file a home or an account root
   holds goes through (`refusalOfFileAt` in private-files.ts). On Linux that
   is a store at or below the top of a FUSE mount another account made,
   whose daemon would answer each lookup there and get each write, or a mount
   table that can't be read; on any system, a store in a home this process
   refused. The start of a server already refuses such a home before it
   spawns; this covers the restores and cleanups that run after a start, and
   the cleanup at sign-out. */
function throwIfStoreFilesRefused(databasePath: string, marker: string | null = null): void {
  const names = [
    databasePath,
    migrationBackupPath(databasePath),
    migrationBackupTempPath(databasePath),
    migrationRestoreIntentPath(databasePath),
    ...SQLITE_SIDE_FILE_SUFFIXES.map((suffix) => databasePath + suffix),
    ...(marker === null ? [] : [marker]),
  ];
  for (const name of names) {
    const refused = refusalOfFileAt(name);
    if (refused !== null) throw refused;
  }
}

/* lstat that answers null only when nothing is there (ENOENT, ENOTDIR). Any
   other error is thrown, so a store that cannot be read is never taken for one
   with no backup or no intent. */
export function lstatIfPresent(file: string): fs.BigIntStats | null {
  try {
    return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false }) ?? null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw error;
  }
}

function identityOf(stats: fs.BigIntStats): FileIdentity {
  return { ino: stats.ino, size: stats.size, mtimeNs: stats.mtimeNs };
}

/* True where the platform has no uid to compare (Windows). */
export function ownedByCurrentUser(stats: fs.BigIntStats): boolean {
  return typeof process.getuid === 'function' ? stats.uid === BigInt(process.getuid()) : true;
}

function readBackupFile(backupPath: string): MigrationBackupFile {
  const stats = lstatIfPresent(backupPath);
  if (!stats) return { kind: 'missing' };
  if (!stats.isFile()) return { kind: 'not-regular-file' };
  return { kind: 'regular-file', ownedByUser: ownedByCurrentUser(stats), identity: identityOf(stats) };
}

/* The restore intent's JSON: the copy's identity, as decimal strings because
   an inode or a time in nanoseconds does not fit a JSON number. */
interface RestoreIntentRecord {
  readonly ino: string;
  readonly size: string;
  readonly mtimeNs: string;
}

function decimal(value: unknown): bigint | null {
  return typeof value === 'string' && /^-?\d{1,20}$/.test(value) ? BigInt(value) : null;
}

function parseRestoreIntent(text: string): MigrationRestoreIntent {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return { kind: 'unreadable' };
  }
  if (typeof record !== 'object' || record === null) return { kind: 'unreadable' };
  const fields = record as Partial<Record<keyof RestoreIntentRecord, unknown>>;
  const ino = decimal(fields.ino);
  const size = decimal(fields.size);
  const mtimeNs = decimal(fields.mtimeNs);
  if (ino === null || size === null || mtimeNs === null) return { kind: 'unreadable' };
  return { kind: 'recorded', copy: { ino, size, mtimeNs } };
}

/* An error opening or reading the intent is thrown, like lstatIfPresent's, so
   an intent that cannot be read is never taken for no intent. */
function readRestoreIntent(intentPath: string): MigrationRestoreIntent {
  const stats = lstatIfPresent(intentPath);
  if (!stats) return { kind: 'missing' };
  if (!stats.isFile() || stats.size > RESTORE_INTENT_MAX_BYTES) return { kind: 'unreadable' };
  const fd = fs.openSync(intentPath, fs.constants.O_RDONLY | OPEN_NO_FOLLOW);
  try {
    return parseRestoreIntent(fs.readFileSync(fd, 'utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

type RestoreFileFacts = Omit<MigrationRestoreFacts, 'moment'>;

function readRestoreFileFacts(databasePath: string): RestoreFileFacts {
  const database = lstatIfPresent(databasePath);
  return {
    backup: readBackupFile(migrationBackupPath(databasePath)),
    intent: readRestoreIntent(migrationRestoreIntentPath(databasePath)),
    database: database?.isFile() ? identityOf(database) : null,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function restoreFailed(reason: MigrationRestoreFailure, error?: unknown): MigrationRestoreResult {
  diagnostic(
    'main.migration-backup', 'ERROR', `migration_backup_restore_failed_${reason.replace(/-/g, '_')}`,
    ...(error === undefined ? [] : [error]),
  );
  return error === undefined ? { status: 'failed', reason } : { status: 'failed', reason, error: errorText(error) };
}

/** The temp file writeDurableMarker writes a marker's body to before the
 *  rename. */
export function markerTempPath(file: string): string {
  return `${file}.tmp`;
}

/**
 * Write a marker file whole, owner-only, and flush it to disk. The body goes
 * to a new temp file beside the marker, never through a link, which is
 * flushed and then renamed over the marker, so a reader finds no marker or the
 * whole body. The folder is flushed after the rename, so a crash or power loss
 * can't drop the marker once this resolves. A restore writes its markers again
 * with it, and pending-records-delete.ts writes the records marker and its
 * list of unmarked stores with it.
 *
 * The temp file has one name per marker, and a temp a crash left there goes
 * before the new one is created, so none outlives the next write. Every
 * caller writes under the server lifecycle lock, so no two writes of one
 * marker run at once. The rename and the cleanup retry a transient Windows
 * lock, as an antivirus scan of the fresh temp file holds.
 */
export async function writeDurableMarker(file: string, body: string): Promise<void> {
  const temp = markerTempPath(file);
  try {
    await retryOnTransientLock(() => fs.rmSync(temp, { force: true }), RESTORE_LOCK_RETRY);
    const handle = await fsp.open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | OPEN_NO_FOLLOW, 0o600);
    try {
      await handle.writeFile(body);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await retryOnTransientLock(() => fs.renameSync(temp, file), RESTORE_LOCK_RETRY);
  } catch (error) {
    try {
      await retryOnTransientLock(() => fs.rmSync(temp, { force: true }), RESTORE_LOCK_RETRY);
    } catch (cleanupError) {
      diagnostic('main.migration-backup', 'WARNING', 'migration_backup_could_not_remove_a_marker_temp_file', cleanupError);
    }
    throw error;
  }
  await flushDirectory(path.dirname(file));
}

/**
 * Remove a file writeDurableMarker wrote, and flush its folder, so a crash or
 * power loss can't bring it back once this resolves. A file that is already
 * gone counts as removed. The removal retries a transient Windows lock, as
 * writeDurableMarker's rename does, since an antivirus scan can still hold a
 * file written a moment before. pending-records-delete.ts removes a covered
 * records marker and the emptied list of unmarked stores with it.
 */
export async function removeDurably(file: string): Promise<void> {
  await retryOnTransientLock(() => fs.rmSync(file, { force: true }), RESTORE_LOCK_RETRY);
  await flushDirectory(path.dirname(file));
}

/* A restore intent this restore created but could not finish writing, as on a
   full disk. Nothing past it has run, and an intent nobody can read would
   refuse every later spawn, so it goes. */
async function removeUnwrittenIntent(intentPath: string): Promise<void> {
  try {
    await retryOnTransientLock(() => fs.rmSync(intentPath, { force: true }), RESTORE_LOCK_RETRY);
  } catch (error) {
    diagnostic('main.migration-backup', 'WARNING', 'migration_backup_could_not_remove_an_unwritten_restore_intent', error);
  }
}

/* Write the intent and flush it to disk. It is created, never replaced, and
   never through a link. */
async function writeRestoreIntent(intentPath: string, copy: FileIdentity): Promise<void> {
  const record: RestoreIntentRecord = { ino: copy.ino.toString(), size: copy.size.toString(), mtimeNs: copy.mtimeNs.toString() };
  const handle = await fsp.open(
    intentPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | OPEN_NO_FOLLOW, 0o600,
  );
  let written = false;
  try {
    await handle.writeFile(JSON.stringify(record));
    await handle.sync();
    written = true;
  } finally {
    await handle.close();
    if (!written) await removeUnwrittenIntent(intentPath);
  }
}

/* Make a rename or a delete in a folder durable. Windows cannot open a folder
   to flush it, and a flush that fails after the rename is reported, not undone. */
export async function flushDirectory(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const handle = await fsp.open(dir, fs.constants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    diagnostic('main.migration-backup', 'WARNING', 'migration_backup_could_not_flush_the_store_folder', error);
  }
}

/* A marker step 1 writes again: its path and the body it had. `body` is null
   for a records marker that was there at spawn but could not be read, which
   step 1 cannot write back, so the restore stops there. */
interface MarkerRewrite {
  readonly path: string;
  readonly body: string | null;
}

/* Carry out a restore decision: the steps the header comment numbers, from
   the one the decision starts at. `markers` are the markers step 1 writes
   again. */
async function carryOut(
  databasePath: string,
  decision: MigrationRestoreDecision,
  markers: readonly MarkerRewrite[],
): Promise<MigrationRestoreResult> {
  if (decision.action === 'keep') return { status: 'not-needed', reason: decision.reason };
  if (decision.action === 'refuse') return restoreFailed(decision.reason);
  const folder = path.dirname(databasePath);
  const intentPath = migrationRestoreIntentPath(databasePath);
  let step: 'marker' | 'intent' | 'side-files' | 'replace' | 'intent-removal' = 'marker';
  try {
    if (decision.action === 'restore' || decision.action === 'owe-restore') {
      for (const marker of markers) {
        if (marker.body === null) throw new Error('the records delete marker at spawn could not be read');
        await writeDurableMarker(marker.path, marker.body);
      }
      step = 'intent';
      await writeRestoreIntent(intentPath, decision.copy);
      await flushDirectory(folder);
      /* The server may still hold the database, so the rest waits for the
         next spawn, which proves the port free first. */
      if (decision.action === 'owe-restore') return restoreFailed('server-not-stopped');
    }
    if (decision.action !== 'drop-intent') {
      step = 'side-files';
      for (const suffix of SQLITE_SIDE_FILE_SUFFIXES) {
        await retryOnTransientLock(() => fs.rmSync(databasePath + suffix, { force: true }), RESTORE_LOCK_RETRY);
      }
      step = 'replace';
      await retryOnTransientLock(() => fs.renameSync(migrationBackupPath(databasePath), databasePath), RESTORE_LOCK_RETRY);
      await flushDirectory(folder);
    }
    step = 'intent-removal';
    await retryOnTransientLock(() => fs.rmSync(intentPath, { force: true }), RESTORE_LOCK_RETRY);
    await flushDirectory(folder);
  } catch (error) {
    return restoreFailed(step, error);
  }
  diagnostic('main.migration-backup', 'INFO', 'migration_backup_restored');
  return { status: 'restored' };
}

/**
 * Before a spawn opens the store's database, finish a restore an earlier start
 * owes. Call under the lifecycle lock, after the port reap.
 * `proveServerStopped` answers whether nothing holds the server's port; it is
 * asked only when a restore is owed. A `failed` result means the spawn must
 * not happen: `inspect` too where the store's files are refused
 * (throwIfStoreFilesRefused), before any lookup there.
 */
export async function finishInterruptedRestore(
  databasePath: string,
  proveServerStopped: () => Promise<boolean>,
): Promise<MigrationRestoreResult> {
  let facts: RestoreFileFacts;
  try {
    throwIfStoreFilesRefused(databasePath);
    facts = readRestoreFileFacts(databasePath);
  } catch (error) {
    return restoreFailed('inspect', error);
  }
  const serverStopped = facts.intent.kind !== 'missing' && (await proveServerStopped());
  return carryOut(databasePath, decideMigrationRestore({ ...facts, moment: { kind: 'before-spawn', serverStopped } }), []);
}

/**
 * The spawn record of a target: the copy's identity just before its server is
 * spawned, so a restore after that start can tell a copy the start wrote from
 * one that was already there. Call after finishInterruptedRestore. Null when
 * the copy cannot be inspected, or the store's files are refused
 * (throwIfStoreFilesRefused); that start then neither restores nor deletes
 * the backup.
 */
export function migrationSpawnOf(target: MigrationTarget): MigrationSpawn | null {
  try {
    throwIfStoreFilesRefused(target.databasePath);
    const stats = lstatIfPresent(migrationBackupPath(target.databasePath));
    return { ...target, copyAtSpawn: stats ? identityOf(stats) : null };
  } catch (error) {
    diagnostic('main.migration-backup', 'WARNING', 'migration_backup_could_not_inspect_the_backup_at_spawn', error);
    return null;
  }
}

/* The markers a restore after this spawn writes again. Delete all never marks
   the store a server is running or starting on (pending-records-delete.ts),
   so only a records marker that was there at spawn is written again. */
function markersToRewrite(spawn: MigrationTarget, credentialClearOf: CredentialClearLookup): MarkerRewrite[] {
  const markers: MarkerRewrite[] = [];
  const atSpawn = spawn.credentialClearAtSpawn;
  const now = credentialClearOf(path.dirname(spawn.databasePath));
  const rewrite = restoreRewritesCredentialClear({
    markedAtSpawn: atSpawn.marked,
    markSequenceAtSpawn: atSpawn.markSequence,
    markSequenceNow: now.markSequence,
  });
  if (rewrite) markers.push({ path: atSpawn.markerPath, body: '' });
  const records = spawn.recordsDeleteAtSpawn;
  if (records.kind === 'pending') markers.push({ path: records.markerPath, body: records.body });
  if (records.kind === 'unreadable') markers.push({ path: records.markerPath, body: null });
  return markers;
}

/**
 * Put back the copy a start wrote, after that start failed or after the
 * updater stopped the build it started and rejected it. Call under the
 * lifecycle lock. `serverStopped` says the server is known to be gone; without
 * it the restore is only owed, and the next spawn finishes it.
 * `credentialClearOf` is pending-credential-clear's credentialClearState.
 * Where the store's files are refused (throwIfStoreFilesRefused), it fails
 * with `inspect` before any lookup there, the marker's included.
 */
export async function restoreMigrationBackup(
  spawn: MigrationSpawn,
  moment: 'start-failed' | 'update-rejected',
  serverStopped: boolean,
  credentialClearOf: CredentialClearLookup,
): Promise<MigrationRestoreResult> {
  let facts: RestoreFileFacts;
  try {
    // Before the marker's lookup too (markerToRewrite).
    throwIfStoreFilesRefused(spawn.databasePath, spawn.credentialClearAtSpawn.markerPath);
    facts = readRestoreFileFacts(spawn.databasePath);
  } catch (error) {
    return restoreFailed('inspect', error);
  }
  const decision = decideMigrationRestore({ ...facts, moment: { kind: moment, copyAtSpawn: spawn.copyAtSpawn, serverStopped } });
  return carryOut(spawn.databasePath, decision, markersToRewrite(spawn, credentialClearOf));
}

/**
 * Delete a store's backup and any temp beside it, at a moment the cleanup
 * decision allows. Never throws: a backup that cannot be deleted costs disk
 * space only, because a later start restores only a copy that start wrote.
 * Where the store's files are refused (throwIfStoreFilesRefused), it fails
 * before any lookup there, and the backup stays.
 */
export function cleanUpMigrationBackup(databasePath: string, moment: MigrationCleanupMoment): MigrationCleanupResult {
  try {
    throwIfStoreFilesRefused(databasePath);
    const restoreIntentExists = lstatIfPresent(migrationRestoreIntentPath(databasePath)) !== null;
    const decision = decideMigrationCleanup({ moment, restoreIntentExists });
    if (decision.action === 'keep') return { status: 'kept', reason: decision.reason };
    fs.rmSync(migrationBackupPath(databasePath), { force: true });
    fs.rmSync(migrationBackupTempPath(databasePath), { force: true });
    return { status: 'discarded' };
  } catch (error) {
    diagnostic('main.migration-backup', 'WARNING', 'migration_backup_could_not_delete_the_backup', error);
    return { status: 'failed', error: errorText(error) };
  }
}

/** Delete the backup beside a store's database at sign-out, so a copy of the
 *  keys the sign-out clears does not survive it. Never throws. */
export function discardMigrationBackupAtSignOut(storeRoot: string): MigrationCleanupResult {
  return cleanUpMigrationBackup(path.join(storeRoot, STORE_DATABASE_FILE), { kind: 'signed-out' });
}

/** Delete the backup beside a database whose records a delete removed or is
 *  about to remove, so a copy of them does not survive it. Never throws. */
export function discardMigrationBackupAfterRecordsDelete(databasePath: string): MigrationCleanupResult {
  return cleanUpMigrationBackup(databasePath, { kind: 'records-deleted' });
}
