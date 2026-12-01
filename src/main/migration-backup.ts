import { diagnostic } from '../shared/diagnostics';
/*
 * The pre-migration copy of a store's SQLite database, from the desktop side.
 *
 * cowork-server copies the database to `<db>.pre-migration` before it runs a
 * migration that is pending, and at no other start. This module puts that copy
 * back when the start that took it fails, or when the updater rejects the build
 * it started, so the previous build meets a database it can open. It deletes
 * the copy once a start is accepted, and at sign-out. The decisions are pure
 * functions in update-logic.ts (decideMigrationRestore, decideMigrationCleanup);
 * this module reads the facts they need and does the file work.
 *
 * A restore is crash-safe. It writes the store's pending credential clear
 * marker again when the store had one at spawn, so a restore never brings back
 * keys the user signed out of. It copies the backup to
 * `<db>.pre-migration.restoring` and flushes it to disk: that file is the
 * restore's intent. It deletes SQLite's `-journal`, `-wal` and `-shm` beside
 * the database, because a hot journal left there is played back onto the
 * restored file and corrupts it. Then it renames the intent over the database. Once the
 * side files are gone the old database is no longer safe to open, so a start
 * that finds the intent finishes the restore from the kept backup before it
 * spawns, and refuses to spawn when it cannot.
 */

import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { CHANNELS } from './channels';
import { retryOnTransientLock } from './fs-retry';
import {
  decideMigrationCleanup,
  decideMigrationRestore,
  type MigrationBackupFile,
  type MigrationCleanupMoment,
  type MigrationRestoreKeepReason,
  type MigrationRestoreMoment,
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
const SQLITE_SIDE_FILE_SUFFIXES = ['-journal', '-wal', '-shm'] as const;

/* A restore on Windows can meet a handle that the server's python, an
   antivirus scan or the indexer still holds. Twelve tries 100 ms apart and
   widening wait about 6.6 s in all; fs-retry's default waits under one. */
const RESTORE_LOCK_RETRY = { attempts: 12, baseDelayMs: 100 } as const;

/* Bytes read and written per step of the backup copy. */
const COPY_CHUNK_BYTES = 1024 * 1024;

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

/** The database a spawn gives the server, and what a restore of it must put
 *  back beside it. */
export interface MigrationTarget {
  /** The SQLite file the server opens, as an absolute path. */
  readonly databasePath: string;
  /** The store's pending credential clear marker, when the store had one at
   *  spawn, so a restore writes it again; null when it had none. */
  readonly pendingClearMarker: string | null;
}

/** A target together with the time its server was spawned. */
export interface MigrationSpawn extends MigrationTarget {
  readonly spawnedAtMs: number;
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
 * server. `pendingClearMarkerOf` is pending-credential-clear's
 * pendingCredentialClearMarker; it is passed in because that module imports
 * this one for the sign-out cleanup.
 */
export function migrationTargetFromEnv(
  env: NodeJS.ProcessEnv,
  pendingClearMarkerOf: (storeRoot: string) => string | null,
): MigrationTarget | null {
  const databasePath = databasePathFromSpawnEnv(env);
  if (!databasePath) return null;
  return { databasePath, pendingClearMarker: pendingClearMarkerOf(path.dirname(databasePath)) };
}

/** Why a restore the database needed did not happen. A refusal wrote nothing;
 *  a step names the write that failed, and the steps before it are done. */
export type MigrationRestoreFailure =
  | MigrationRestoreRefusal
  | 'inspect'
  | 'marker'
  | 'intent'
  | 'side-files'
  | 'replace';

export type MigrationRestoreResult =
  | { readonly status: 'restored' }
  | { readonly status: 'not-needed'; readonly reason: MigrationRestoreKeepReason }
  | { readonly status: 'failed'; readonly reason: MigrationRestoreFailure; readonly error?: string };

export type MigrationCleanupResult =
  | { readonly status: 'discarded' }
  | { readonly status: 'kept'; readonly reason: 'held' | 'restore-intent' }
  | { readonly status: 'failed'; readonly error: string };

/* lstat that answers null only when nothing is there (ENOENT, ENOTDIR). Any
   other error is thrown, so a store that cannot be read is never taken for one
   with no backup or no intent. */
function lstatIfPresent(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false }) ?? null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw error;
  }
}

/* True where the platform has no uid to compare (Windows). */
function ownedByCurrentUser(stats: fs.Stats): boolean {
  return typeof process.getuid === 'function' ? stats.uid === process.getuid() : true;
}

function readBackupFile(backupPath: string): MigrationBackupFile {
  const stats = lstatIfPresent(backupPath);
  if (!stats) return { kind: 'missing' };
  if (!stats.isFile()) return { kind: 'not-regular-file' };
  return { kind: 'regular-file', ownedByUser: ownedByCurrentUser(stats), mtimeMs: stats.mtimeMs };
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

/* An empty file, flushed to disk, with owner-only permissions. */
async function writeDurableEmptyFile(file: string): Promise<void> {
  const handle = await fsp.open(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | OPEN_NO_FOLLOW, 0o600);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/* Copy the backup into the intent and flush it to disk. Neither path is
   followed if it is a link. A fresh restore creates the intent and fails if
   one appeared; a restore being finished truncates the existing intent instead
   of removing it, so the intent exists for the whole copy and a crash in it
   still leaves the next start a restore to finish. */
async function copyBackupToIntent(backupPath: string, intentPath: string, intentExists: boolean): Promise<void> {
  const source = await fsp.open(backupPath, fs.constants.O_RDONLY | OPEN_NO_FOLLOW);
  try {
    const create = intentExists ? fs.constants.O_TRUNC : fs.constants.O_CREAT | fs.constants.O_EXCL;
    const target = await fsp.open(intentPath, fs.constants.O_WRONLY | create | OPEN_NO_FOLLOW, 0o600);
    try {
      const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        let written = 0;
        while (written < bytesRead) {
          written += (await target.write(buffer, written, bytesRead - written)).bytesWritten;
        }
      }
      await target.chmod(0o600);
      await target.sync();
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

/* Make a rename or a delete in a folder durable. Windows cannot open a folder
   to flush it, and a flush that fails after the rename is reported, not undone. */
async function flushDirectory(dir: string): Promise<void> {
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

/* A partial intent left by a failed copy. If it cannot be removed, the next
   start finishes the restore from the backup instead, which is also safe. */
function removePartialIntent(intentPath: string): void {
  try {
    fs.rmSync(intentPath, { force: true });
  } catch (error) {
    diagnostic('main.migration-backup', 'WARNING', 'migration_backup_could_not_remove_a_partial_restore_intent', error);
  }
}

/* Steps 0 to 3 of the restore; the header comment says why each one is there. */
async function putBackupBack(target: MigrationTarget, intentExists: boolean): Promise<MigrationRestoreResult> {
  const { databasePath, pendingClearMarker } = target;
  const intentPath = migrationRestoreIntentPath(databasePath);
  let step: 'marker' | 'intent' | 'side-files' | 'replace' = 'marker';
  try {
    if (pendingClearMarker) await writeDurableEmptyFile(pendingClearMarker);
    step = 'intent';
    await copyBackupToIntent(migrationBackupPath(databasePath), intentPath, intentExists);
    await flushDirectory(path.dirname(databasePath));
    step = 'side-files';
    for (const suffix of SQLITE_SIDE_FILE_SUFFIXES) {
      await retryOnTransientLock(() => fs.rmSync(databasePath + suffix, { force: true }), RESTORE_LOCK_RETRY);
    }
    step = 'replace';
    await retryOnTransientLock(() => fs.renameSync(intentPath, databasePath), RESTORE_LOCK_RETRY);
  } catch (error) {
    /* A fresh restore that failed while it wrote its intent changed nothing
       else, so the database is intact and a partial intent must not make the
       next start refuse it. An intent that already existed (EEXIST) is not
       this restore's to remove. */
    if (step === 'intent' && !intentExists && (error as NodeJS.ErrnoException).code !== 'EEXIST') {
      removePartialIntent(intentPath);
    }
    return restoreFailed(step, error);
  }
  await flushDirectory(path.dirname(databasePath));
  diagnostic('main.migration-backup', 'INFO', 'migration_backup_restored');
  return { status: 'restored' };
}

async function runRestore(target: MigrationTarget, moment: MigrationRestoreMoment): Promise<MigrationRestoreResult> {
  const { databasePath } = target;
  let intentExists: boolean;
  let backup: MigrationBackupFile;
  try {
    intentExists = lstatIfPresent(migrationRestoreIntentPath(databasePath)) !== null;
    backup = readBackupFile(migrationBackupPath(databasePath));
  } catch (error) {
    return restoreFailed('inspect', error);
  }
  const decision = decideMigrationRestore({ moment, backup, restoreIntentExists: intentExists });
  switch (decision.action) {
    case 'keep':
      return { status: 'not-needed', reason: decision.reason };
    case 'refuse':
      return restoreFailed(decision.reason);
    case 'restore':
    case 'finish-restore':
      return putBackupBack(target, intentExists);
  }
}

/**
 * Finish a restore that stopped part-way, before a spawn opens the store's
 * database. Call under the lifecycle lock, with no server of this app on the
 * store. A `failed` result means the spawn must not happen.
 */
export function finishInterruptedRestore(target: MigrationTarget): Promise<MigrationRestoreResult> {
  return runRestore(target, { kind: 'before-spawn' });
}

/**
 * Put back the backup a start took, after that start failed or after the
 * updater stopped the build it started and rejected it. Call under the
 * lifecycle lock. `serverStopped` says the server's exit was seen; without it
 * nothing is written.
 */
export function restoreMigrationBackup(
  spawn: MigrationSpawn,
  moment: 'start-failed' | 'update-rejected',
  serverStopped: boolean,
): Promise<MigrationRestoreResult> {
  return runRestore(spawn, { kind: moment, spawnedAtMs: spawn.spawnedAtMs, serverStopped });
}

/**
 * Delete a store's backup and any temp beside it, at a moment the cleanup
 * decision allows. Never throws: a backup that cannot be deleted costs disk
 * space only, because a later start never restores a backup older than itself.
 */
export function cleanUpMigrationBackup(databasePath: string, moment: MigrationCleanupMoment): MigrationCleanupResult {
  try {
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
