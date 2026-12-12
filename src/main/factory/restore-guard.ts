import * as fs from 'fs';
import * as path from 'path';
import { diagnostic } from '../../shared/diagnostics';
import {
  FACTORY_BACKUP_SUFFIX,
  FACTORY_NEWER_REFUSAL,
  RESTORE_MARKER_SUFFIX,
  RESTORE_TEMP_SUFFIX,
  SET_ASIDE_SUFFIX,
  SQLITE_COMPANION_SUFFIXES,
  restoreMarkerJson,
} from '../../shared/factory-contract';
import type { FactoryStartFailure } from '../../shared/factory-start';
import { SERVER_REFUSAL_PREFIX } from '../../shared/server-launch';
import { writeDurableMarker, type RecordsDeleteState } from '../migration-backup';
import { hasPendingCredentialClear, markStoresForCredentialClear } from '../pending-credential-clear';
import { recordsDeleteState } from '../pending-records-delete';
import { sidecarDatabasePath } from './sidecar-database';

/*
 * Desktop main's side of a factory data migration that fails.
 *
 * The sidecar copies an existing database to `cowork.db.factory-backup` before
 * it migrates it. Just before each spawn, startServer (in server-process.ts)
 * calls prepareFactoryStart, which finishes a restore an exit cut off and notes
 * the start. When that start fails, startServer's failure branch reaps the
 * child and calls settleFailedFactoryStart, which writes the backup back over
 * the database, so an older build can open it again. A successful start calls
 * settleStartedFactoryStart, which deletes the backup. A start that fails
 * before its spawn calls clearFactoryStartState. The window reads the outcome
 * through factoryStartState and onFactoryStartState (src/main/factory/ipc.ts).
 */

const LOGGER = 'main.factory';
const NEWER_REFUSAL_LINE = SERVER_REFUSAL_PREFIX + FACTORY_NEWER_REFUSAL;

/* The restore marker's own temp file, renamed over the marker once it is on
   disk. Only desktop main reads it. */
const MARKER_TEMP_SUFFIX = '.tmp';

/* What a start noted just before its spawn. */
export interface FactoryStart {
  /* The SQLite file this start's sidecar opens, or null when the guard must
     leave the store alone (sidecarDatabasePath). */
  readonly databasePath: string | null;
  /* Wall-clock ms before the spawn. A backup older than this is from an
     earlier launch, and the guard never restores it. */
  readonly startedAtMs: number;
  /* Whether a sign-out's credential clear was pending beside the database
     (hasPendingCredentialClear). The sidecar consumes it after it takes the
     backup, so a restore of that backup marks the store again. */
  readonly pendingCredentialClear: boolean;
  /* The records delete marker beside the database (recordsDeleteState), with
     its body. The sidecar applies it after it takes the backup, so a restore
     of that backup writes it again. The pre-migration copy, which also holds
     the records, goes at every successful start the updater doesn't hold
     (settleMigrationBackupAfterStart in server-process.ts). */
  readonly pendingRecordsDelete: RecordsDeleteState;
  /* Whether a restore an exit cut off is still unfinished. The start must not
     spawn then: its sidecar would back up the half-swapped database over the
     good backup, and a later start would lay the stale copy over new work. */
  readonly unfinishedRestore: boolean;
}

/* The start's failure text when a cut-off restore can't be finished. */
export const UNFINISHED_RESTORE_ERROR =
  "A restore of Cowork's factory database was cut off and couldn't be finished, so Cowork didn't start. The log names the files beside cowork.db to check.";

/* What the failure branch knows once it has reaped the child. */
export interface FailedStart {
  /* The start's stdout and stderr tail. */
  readonly output: string;
  /* The failure text the start reports (startFailureMessage). */
  readonly exitMessage: string;
  /* Whether the child's exit has been seen. The guard never writes over a
     database a running sidecar may still hold open. */
  readonly sidecarExited: boolean;
}

type StateListener = (state: FactoryStartFailure | null) => void;

let published: FactoryStartFailure | null = null;
const listeners = new Set<StateListener>();

export function factoryStartState(): FactoryStartFailure | null {
  return published;
}

export function onFactoryStartState(listener: StateListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: FactoryStartFailure | null): void {
  if (published === null && next === null) return;
  published = next;
  for (const listener of listeners) {
    try {
      listener(next);
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_start_state_listener_failed', error);
    }
  }
}

/* Test seam: forget the published state and every listener. */
export function resetFactoryStartGuardForTests(): void {
  published = null;
  listeners.clear();
}

/* Call when a start fails before its spawn, so an earlier start's screen
   doesn't stay up for a failure it doesn't describe. */
export function clearFactoryStartState(): void {
  publish(null);
}

/*
 * Call just before the spawn, with the environment the child gets. Finishes a
 * restore that an exit cut off, before the sidecar can back up a half-swapped
 * database over the good backup, and then notes the start. When that restore
 * can't be finished, the start notes it as unfinishedRestore, and startServer
 * fails before its spawn. Never rejects.
 */
export async function prepareFactoryStart(env: NodeJS.ProcessEnv): Promise<FactoryStart> {
  const databasePath = sidecarDatabasePath(env);
  /* No proof is asked here. startServer calls this after it stopped the
     server it recorded, and the sidecar it spawns right after opens this
     database whatever the restore does. */
  const finished = databasePath === null || await finishInterruptedRestore(databasePath, null);
  return { ...noteFactoryStart(env), unfinishedRestore: !finished };
}

/* Notes a start without changing any file; prepareFactoryStart ends with it. */
export function noteFactoryStart(env: NodeJS.ProcessEnv, nowMs: number = Date.now()): FactoryStart {
  const databasePath = sidecarDatabasePath(env);
  return {
    databasePath,
    startedAtMs: nowMs,
    pendingCredentialClear: databasePath !== null && hasPendingCredentialClear(path.dirname(databasePath)),
    pendingRecordsDelete: databasePath === null ? { kind: 'none' } : recordsDeleteState(path.dirname(databasePath)),
    unfinishedRestore: false,
  };
}

/* Whether a start's output holds the sidecar's newer-data refusal line. */
export function holdsNewerFactoryRefusal(output: string): boolean {
  return output.split(/\r?\n/).some((line) => line.trim().startsWith(NEWER_REFUSAL_LINE));
}

/*
 * Call after a failed start has reaped its child. A newer-data refusal is
 * published and never restored over. Otherwise a backup this start wrote is
 * restored and the restore published. With no such backup, an earlier restore
 * stays published with this start's failure text, since the database is still
 * the restored one; with no earlier restore, the state clears and the failure
 * shows as it always has. Never rejects: a restore that fails is logged and
 * leaves today's failure handling to report the start.
 */
export async function settleFailedFactoryStart(start: FactoryStart, failure: FailedStart): Promise<void> {
  try {
    publish(await failedStartState(start, failure));
  } catch (error) {
    diagnostic(LOGGER, 'ERROR', 'factory_start_failure_not_settled', error);
    publish(null);
  }
}

/* Call when a start succeeds: the factory backup has done its job, and it
   goes. The pre-migration copy belongs to the app's migration restore, and
   startServer's settleMigrationBackupAfterStart (server-process.ts) settles
   it just before this. Never rejects. */
export async function settleStartedFactoryStart(start: FactoryStart): Promise<void> {
  publish(null);
  if (start.databasePath === null) return;
  try {
    await fs.promises.unlink(start.databasePath + FACTORY_BACKUP_SUFFIX);
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) diagnostic(LOGGER, 'WARNING', 'factory_backup_removal_failed', error);
  }
}

async function failedStartState(start: FactoryStart, failure: FailedStart): Promise<FactoryStartFailure | null> {
  if (holdsNewerFactoryRefusal(failure.output)) return { kind: 'newer-commit' };
  if (start.databasePath === null) return null;
  const backup = await backupFromThisStart(start.databasePath, start.startedAtMs);
  if (backup === null) {
    return published?.kind === 'restored' ? { kind: 'restored', exitMessage: failure.exitMessage } : null;
  }
  if (!failure.sidecarExited) {
    diagnostic(LOGGER, 'ERROR', 'factory_restore_skipped_sidecar_still_running');
    return null;
  }
  const restored = await restoreBackup(start.databasePath, backup, start.pendingCredentialClear, start.pendingRecordsDelete);
  return restored ? { kind: 'restored', exitMessage: failure.exitMessage } : null;
}

/* The backup's path when this start wrote it, else null. */
async function backupFromThisStart(databasePath: string, startedAtMs: number): Promise<string | null> {
  const backup = databasePath + FACTORY_BACKUP_SUFFIX;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(backup);
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) diagnostic(LOGGER, 'ERROR', 'factory_backup_unreadable', error);
    return null;
  }
  if (!stat.isFile()) {
    diagnostic(LOGGER, 'ERROR', 'factory_backup_not_a_regular_file');
    return null;
  }
  if (stat.mtimeMs < startedAtMs) {
    diagnostic(LOGGER, 'INFO', 'factory_backup_predates_this_start');
    return null;
  }
  return backup;
}

/*
 * Writes the backup over the database, and returns whether it did.
 *
 * The copy goes to a temp file beside the database and is fsynced first, so a
 * failed copy leaves the database as it was. Before anything moves, the store
 * is marked for a pending credential clear again when the start had one, its
 * records delete marker is written again when the start had one, and the
 * restore marker is written; when any of them can't be, nothing moves. SQLite's
 * companion files are then moved aside before the rename, so none of them can
 * replay onto the restored file if the process dies midway, and they go back if
 * the rename fails. They are deleted only once the restored file is in place.
 * The backup stays: it is the only copy until a start succeeds. An exit that
 * cuts the swap off is finished by the next start's prepareFactoryStart.
 */
async function restoreBackup(
  databasePath: string,
  backup: string,
  pendingCredentialClear: boolean,
  pendingRecordsDelete: RecordsDeleteState,
): Promise<boolean> {
  const temp = databasePath + RESTORE_TEMP_SUFFIX;
  try {
    await copyDurably(backup, temp);
  } catch (error) {
    diagnostic(LOGGER, 'ERROR', 'factory_restore_copy_failed', error);
    await removeIfPresent(temp);
    return false;
  }

  /* The failed start may have cleared the store's provider keys and consumed
     the sign-out's marker after it took the backup, which still holds them. So
     the store is marked again, and the next start clears them before it serves.
     The canonical helper logs a failed write and goes on, so the marker is
     checked: a restore never brings the keys back without it. */
  if (pendingCredentialClear) {
    const store = path.dirname(databasePath);
    markStoresForCredentialClear([store], null);
    if (!hasPendingCredentialClear(store)) {
      diagnostic(LOGGER, 'ERROR', 'factory_restore_skipped_credential_clear_not_marked');
      await removeIfPresent(temp);
      return false;
    }
  }

  /* The same holds for a records delete: the failed start may have deleted
     the user's records and consumed the marker after it took the backup,
     which still holds them. So the marker is written again with the body it
     had, and the next start deletes them before it serves. A marker that
     couldn't be read at the start can't be written back, so nothing moves. */
  if (pendingRecordsDelete.kind !== 'none') {
    try {
      if (pendingRecordsDelete.kind === 'unreadable') throw new Error('the records delete marker at the start could not be read');
      await writeDurableMarker(pendingRecordsDelete.markerPath, pendingRecordsDelete.body);
    } catch (error) {
      diagnostic(LOGGER, 'ERROR', 'factory_restore_skipped_records_delete_not_marked', error);
      await removeIfPresent(temp);
      return false;
    }
  }

  /* A marker an earlier restore left stays if this swap fails: nothing may
     have read it yet, and a spurious one costs only one extra epoch change. */
  const marker = databasePath + RESTORE_MARKER_SUFFIX;
  let markerWasThere: boolean;
  try {
    markerWasThere = await isPresent(marker);
    await writeRestoreMarker(marker, new Date());
  } catch (error) {
    diagnostic(LOGGER, 'ERROR', 'factory_restore_marker_write_failed', error);
    await removeIfPresent(temp);
    return false;
  }

  const setAside: string[] = [];
  try {
    await setCompanionsAside(databasePath, setAside);
    await fs.promises.rename(temp, databasePath);
  } catch (error) {
    diagnostic(LOGGER, 'ERROR', 'factory_restore_swap_failed', error);
    if (await putBack(setAside)) {
      await removeIfPresent(temp);
      if (!markerWasThere) await removeIfPresent(marker);
    } else {
      /* A companion still aside would read as a finished swap if the copy
         went, so the copy and the marker stay for prepareFactoryStart. */
      diagnostic(LOGGER, 'ERROR', 'factory_restore_left_for_the_next_start');
    }
    return false;
  }

  for (const companion of setAside) await removeIfPresent(companion + SET_ASIDE_SUFFIX);
  diagnostic(LOGGER, 'WARNING', 'factory_backup_restored_after_failed_start');
  return true;
}

/*
 * Finishes a restore that an exit cut off, and returns whether none is left
 * owed. Never rejects. Call only while no sidecar this process runs holds the
 * database: prepareFactoryStart calls it just before a spawn, and Delete all
 * for each store it marks (markStoresForRecordsDelete in
 * pending-records-delete.ts).
 *
 * restoreBackup moves companion files aside only once the copy is whole on disk
 * and its markers are written. So a set-aside file means the swap had begun.
 * With the copy still there, the rename had not run: what is left of the
 * migrated database's companions goes aside too, and the copy takes the
 * database's place. Without the copy, only the deletes were left. With no
 * set-aside file, a copy is from a restore that never began its swap, and it
 * goes. A marker's temp file is always partial, and it goes too.
 *
 * `proveServerStopped` answers whether no server can still hold the database,
 * as the app's migration restore asks before it puts its copy back. It is
 * asked only once a swap began, and without its proof the swap stays for a
 * later call. Delete all passes noOtherServerLeft (server-process.ts), since
 * a server an earlier launch left unchecked may still hold another store's
 * database. prepareFactoryStart passes null.
 */
export async function finishInterruptedRestore(
  databasePath: string,
  proveServerStopped: (() => Promise<boolean>) | null,
): Promise<boolean> {
  const temp = databasePath + RESTORE_TEMP_SUFFIX;
  try {
    await removeIfPresent(databasePath + RESTORE_MARKER_SUFFIX + MARKER_TEMP_SUFFIX);
    let swapBegan = false;
    for (const suffix of SQLITE_COMPANION_SUFFIXES) {
      if (await isPresent(databasePath + suffix + SET_ASIDE_SUFFIX)) swapBegan = true;
    }
    if (!swapBegan) {
      await removeIfPresent(temp);
      return true;
    }
    if (proveServerStopped && !(await proveServerStopped())) {
      diagnostic(LOGGER, 'WARNING', 'factory_interrupted_restore_left_while_a_server_may_hold_the_database');
      return false;
    }
    if (await isPresent(temp)) {
      const setAside: string[] = [];
      try {
        await setCompanionsAside(databasePath, setAside);
        await fs.promises.rename(temp, databasePath);
      } catch (error) {
        await putBack(setAside);
        throw error;
      }
    }
    for (const suffix of SQLITE_COMPANION_SUFFIXES) await removeIfPresent(databasePath + suffix + SET_ASIDE_SUFFIX);
    diagnostic(LOGGER, 'WARNING', 'factory_interrupted_restore_finished');
    return true;
  } catch (error) {
    diagnostic(LOGGER, 'ERROR', 'factory_interrupted_restore_not_finished', error);
    return false;
  }
}

async function copyDurably(source: string, target: string): Promise<void> {
  await fs.promises.copyFile(source, target);
  const handle = await fs.promises.open(target, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/* Writes the marker through a temp file that is fsynced and then renamed over
   it, so a reader never sees a partial body. */
async function writeRestoreMarker(marker: string, restoredAt: Date): Promise<void> {
  const temp = marker + MARKER_TEMP_SUFFIX;
  try {
    const handle = await fs.promises.open(temp, 'w');
    try {
      await handle.writeFile(restoreMarkerJson(restoredAt));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.promises.rename(temp, marker);
  } catch (error) {
    await removeIfPresent(temp);
    throw error;
  }
}

/* Moves each companion file that exists aside, adding it to `setAside` as it
   goes, so a caller that catches a failure midway can put back what moved. */
async function setCompanionsAside(databasePath: string, setAside: string[]): Promise<void> {
  for (const suffix of SQLITE_COMPANION_SUFFIXES) {
    const companion = databasePath + suffix;
    if (await renameIfPresent(companion, companion + SET_ASIDE_SUFFIX)) setAside.push(companion);
  }
}

/* Renames `from` to `to`; false when `from` does not exist. */
async function renameIfPresent(from: string, to: string): Promise<boolean> {
  try {
    await fs.promises.rename(from, to);
    return true;
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return false;
    throw error;
  }
}

/* Puts each companion back, and returns whether every one went back. */
async function putBack(setAside: readonly string[]): Promise<boolean> {
  let allBack = true;
  for (const companion of setAside) {
    try {
      await fs.promises.rename(companion + SET_ASIDE_SUFFIX, companion);
    } catch (error) {
      diagnostic(LOGGER, 'ERROR', 'factory_restore_put_back_failed', error);
      allBack = false;
    }
  }
  return allBack;
}

/* Whether `file` exists. Any error but ENOENT is thrown, never read as absent. */
async function isPresent(file: string): Promise<boolean> {
  try {
    await fs.promises.lstat(file);
    return true;
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return false;
    throw error;
  }
}

async function removeIfPresent(file: string): Promise<void> {
  try {
    await fs.promises.unlink(file);
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) diagnostic(LOGGER, 'WARNING', 'factory_restore_cleanup_failed', error);
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
