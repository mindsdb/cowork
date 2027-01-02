/*
 * Which stores Delete all asks the sidecar to delete the user's records in
 * before they serve again.
 *
 * Delete all (Settings › Factory › Records) can delete only the records of the
 * store a sidecar is serving. Every other store of the account, each
 * organization's own `cowork.db`, would keep them. So once that sidecar's
 * delete has committed, desktop main drops a marker beside each of the
 * others, and cowork-server deletes the user's records there at startup,
 * before it binds, and then removes the marker (PENDING_RECORDS_DELETE_MARKER,
 * mirrored in cowork-server's cowork/factory/contract.py). Right after it
 * writes a store's marker, desktop main finishes the restore it still owes
 * that store, so no restore copy keeps the marker waiting or brings the
 * records back. A store whose restore it can't finish keeps its copy, and
 * Delete all reads incomplete.
 *
 * Before it asks the sidecar to delete, desktop main lists the stores it would
 * mark in a file at the account root, and it drops each store from that list
 * once its marker is on disk. A store whose marker can't be written, or that
 * a quit or a delete the sidecar didn't answer cut off, stays on the list, so
 * Settings keeps naming it until a later Delete all marks it.
 *
 * Any store's start applies the account's other markers too, in each store
 * whose schema stands at the starting build's heads. A quarantine bucket an
 * earlier desktop process made is never served again, so when one stands
 * behind those heads, that start brings a copy of it to the heads, applies
 * the marker on the copy and swaps the copy in. The store of an organization
 * the person no longer belongs to is never served again either, so its
 * marker says so (`served_again` false) and a start treats it as such a
 * bucket. Desktop main can tell only when the person's organizations were
 * read in full; otherwise the marker says the store may be served again. Any
 * other organization's store behind those heads, the account root's
 * included, keeps its marker until its own next start. This process's own
 * bucket, which it can serve again, keeps its marker behind those heads too
 * (processQuarantineBucketEnv). A store newer than the starting build keeps
 * its marker for a build that knows its schema. Another store also keeps its
 * marker while desktop main owes it a restore, as after a failed start of
 * that store, and until every engine agent the delete marked there has lost
 * its Code task. A marker whose delete fails stays, and that store serves
 * anyway. Settings keeps naming the store's organization meanwhile, until a
 * start deletes the records, or until a Delete all that store's sidecar
 * answers covers the marker and main removes it.
 *
 * Main reads markers for Settings' list of the stores that still hold
 * records, to remove the marker of the store whose sidecar answered Delete
 * all once that delete covered its user, and to write a store's marker again
 * when a database restore puts back a copy taken before the sidecar consumed
 * it (noteFactoryStart in restore-guard.ts and migrationTargetFromEnv in
 * migration-backup.ts read it at each spawn for that).
 */

import * as fs from 'fs';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import {
  FACTORY_BACKUP_SUFFIX,
  FACTORY_BACKUP_TEMP_SUFFIX,
  PENDING_RECORDS_DELETE_MARKER,
  PROCESS_QUARANTINE_BUCKET_ENV,
  RESTORE_TEMP_SUFFIX,
  SET_ASIDE_SUFFIX,
  SQLITE_COMPANION_SUFFIXES,
  pendingRecordsDeleteJson,
  type PendingRecordsDelete,
} from '../shared/factory-contract';
import type { FactoryRecordsPendingStore } from '../shared/factory-records';
import { ORGS_DIR, QUARANTINE_PREFIX, accountDataHome, readOrgClaim } from './account-data';
import {
  STORE_DATABASE_FILE,
  discardMigrationBackupAfterRecordsDelete,
  finishInterruptedRestore as finishInterruptedMigrationRestore,
  migrationBackupPath,
  removeDurably,
  writeDurableMarker,
  type RecordsDeleteState,
} from './migration-backup';
import { accountStores } from './pending-credential-clear';

const LOGGER = 'main.pending-records-delete';

/* The most of a marker that is read. A real one is under 200 bytes. */
const MARKER_MAX_BYTES = 4096;

/* The stores of an account that Delete all still owes a marker, kept at the
   account root, one per line, each by its path relative to that root ('.'
   for the root itself). Only desktop main reads it. */
const UNMARKED_STORES_FILE = '.pending-records-delete-unmarked';

/* The most of that list that is read. A line is a short folder name. */
const UNMARKED_STORES_MAX_BYTES = 64 * 1024;

/* Undefined on Windows, which has no symlink flag for open. */
const OPEN_NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/**
 * The stores Delete all marks: every store of the account that holds a
 * database, except the one whose sidecar just deleted the records. A store
 * with no database holds no records, and its folder is never created, since a
 * new organization folder would read as a new partition (account-data.ts).
 *
 * Args: `accountRoot` is the signed-in account's data root; `deletedStore` the
 * store whose sidecar answered the delete.
 */
export function storesToMarkForRecordsDelete(accountRoot: string, deletedStore: string): string[] {
  const deleted = path.resolve(deletedStore);
  return accountStores(accountRoot).filter(
    (root) => path.resolve(root) !== deleted && fs.existsSync(path.join(root, STORE_DATABASE_FILE)),
  );
}

/**
 * Whether a process may serve a store again, which its marker's
 * `served_again` says. False only for an organization's store under the
 * account's `orgs` folder whose organization `organizations` doesn't hold.
 * Quarantine buckets are left true: the sidecar treats every bucket but this
 * process's own as never served again already, and this process can serve
 * its own again (processQuarantineBucketEnv).
 *
 * Args: `organizations` the ids of every organization the person belongs to,
 * or null when they couldn't be read in full, which leaves every store true.
 * An empty set leaves every store true too: a signed-in person belongs to at
 * least one organization, so a read that found none failed, as one does when
 * the access token can't be refreshed.
 */
export function storeServedAgain(accountRoot: string, storeRoot: string, organizations: ReadonlySet<string> | null): boolean {
  if (organizations === null || organizations.size === 0) return true;
  if (path.dirname(path.resolve(storeRoot)) !== path.resolve(accountRoot, ORGS_DIR)) return true;
  const segment = path.basename(storeRoot);
  return segment.startsWith(QUARANTINE_PREFIX) || organizations.has(segment);
}

/** What each marker says: whose records the store deletes, when Delete all
 *  asked, and whether a process may serve the store again. */
export interface RecordsDeleteMarking {
  readonly userId: string;
  readonly requestedAt: Date;
  /** storeServedAgain for one store. */
  readonly servedAgain: (storeRoot: string) => boolean;
}

/** What marking did: the stores whose marker couldn't be written, and the
 *  stores that still keep a copy of their records, because an owed restore
 *  couldn't be finished or a backup couldn't be discarded. */
export interface RecordsMarkResult {
  readonly unmarked: readonly string[];
  readonly backupsKept: readonly string[];
}

/* Finishes a factory restore an exit cut off, and answers whether none is
   left owed (finishInterruptedRestore in restore-guard.ts). It finishes a
   swap that began only once `proveServerStopped` answers true. */
export type FinishFactoryRestore = (
  databasePath: string,
  proveServerStopped: (() => Promise<boolean>) | null,
) => Promise<boolean>;

/**
 * Drop a marker in each store, finish the restores desktop main owes it, and
 * discard its leftover backup copies, as a sign-out does. Best effort per
 * store, so one that can't be written never stops the rest; the result names
 * it.
 *
 * An owed restore puts a copy back that was taken before a failed start
 * deleted records, so it runs only once the store's marker is on disk: a crash
 * between the two then leaves the marker, which deletes the restored records
 * at a later start. A store whose marker can't be written keeps its owed
 * restore for its own next spawn, which finishes it before the sidecar opens
 * the database.
 *
 * Both restores put their copy back only on proof that no server holds the
 * store's database. Without that proof, the store keeps its owed restore and
 * its copy for its own next spawn, and the result names it among the stores
 * that keep a copy.
 *
 * Args: `stores` from `storesToMarkForRecordsDelete`, none of which a sidecar
 * may be running or starting on; `marking` what each marker says;
 * `finishFactoryRestore` restore-guard.ts's finishInterruptedRestore;
 * `proveServerStopped` server-process.ts's noOtherServerLeft, which answers
 * whether no server but the running sidecar can hold a store's database.
 * Both modules import this one, so the caller passes them in.
 * Side effects: writes each marker through a temp file and a rename, finishes
 * the app's migration restore and then the factory's restore, as a spawn does
 * (startServer in server-process.ts), and deletes the factory backup, its
 * temp, what the factory's restore left and the pre-migration backup beside
 * each store's database.
 */
export async function markStoresForRecordsDelete(
  stores: readonly string[],
  marking: RecordsDeleteMarking,
  finishFactoryRestore: FinishFactoryRestore,
  proveServerStopped: () => Promise<boolean>,
): Promise<RecordsMarkResult> {
  const unmarked: string[] = [];
  const backupsKept: string[] = [];
  for (const root of stores) {
    const database = path.join(root, STORE_DATABASE_FILE);
    const body = pendingRecordsDeleteJson(marking.userId, marking.requestedAt, marking.servedAgain(root));
    try {
      await writeDurableMarker(path.join(root, PENDING_RECORDS_DELETE_MARKER), body);
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'records_delete_could_not_mark_a_store', error);
      unmarked.push(root);
      if (!discardLeftoverBackups(database)) backupsKept.push(root);
      continue;
    }
    const restoresFinished = await finishOwedRestores(database, finishFactoryRestore, proveServerStopped);
    const backupsDiscarded = discardLeftoverBackups(database);
    if (!restoresFinished || !backupsDiscarded) backupsKept.push(root);
  }
  return { unmarked, backupsKept };
}

/* Finishes the restores desktop main owes a store, in a spawn's order, and
   returns whether no copy of the store's records is left from them. A failed
   migration restore stops there, as it stops a spawn, and its intent stays
   for that store's next spawn; only a copy still on disk then keeps the
   records, so an intent whose copy is gone keeps none. The factory's restore
   logs a file its cleanup can't remove and still reports the restore
   finished, so what it left is removed again here, and a file that stays
   keeps the store. */
async function finishOwedRestores(
  database: string,
  finishFactoryRestore: FinishFactoryRestore,
  proveServerStopped: () => Promise<boolean>,
): Promise<boolean> {
  const factoryRestoreFiles = [
    database + RESTORE_TEMP_SUFFIX,
    ...SQLITE_COMPANION_SUFFIXES.map((suffix) => database + suffix + SET_ASIDE_SUFFIX),
  ];
  const migration = await finishInterruptedMigrationRestore(database, proveServerStopped);
  if (migration.status === 'failed') return !anyPresent([migrationBackupPath(database), ...factoryRestoreFiles]);
  if (!(await finishFactoryRestore(database, proveServerStopped))) return false;
  return removeCopies(factoryRestoreFiles, 'records_delete_could_not_remove_a_factory_restore_file');
}

/* Whether any of the files is there, a link included. A file that can't be
   looked at counts as there. */
function anyPresent(files: readonly string[]): boolean {
  return files.some((file) => {
    try {
      return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return false;
      diagnostic(LOGGER, 'WARNING', 'records_delete_could_not_inspect_a_restore_copy', error);
      return true;
    }
  });
}

/* Deletes each file, and returns whether every one is gone. */
function removeCopies(files: readonly string[], failureEvent: string): boolean {
  let removed = true;
  for (const file of files) {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', failureEvent, error);
      removed = false;
    }
  }
  return removed;
}

/**
 * Remove the marker of the store whose sidecar just answered Delete all, when
 * that delete covered it. A store keeps its marker and serves when the delete
 * at its start fails, and the sidecar applies a marker to every record of its
 * user, whenever it was made. Left in place after the served delete, the
 * marker would delete at the next start the records made since. A marker for
 * another user, or one whose body names no user, stays.
 *
 * Returns false when a covered marker couldn't be removed.
 *
 * Args: `storeRoot` is the store the sidecar serves; `userId` the Factory
 * owner whose records it deleted. Call under the server lifecycle lock, after
 * the delete committed: the sidecar reads its marker only at its start, and
 * nothing else writes one beside a store a sidecar is serving.
 * Side effects: removes the marker, retrying a transient Windows lock, and
 * flushes its folder (removeDurably).
 */
export async function removeCoveredRecordsDeleteMarker(storeRoot: string, userId: string): Promise<boolean> {
  const state = recordsDeleteState(storeRoot);
  if (state.kind !== 'pending' || markerFields(state.body)?.user_id !== userId) return true;
  try {
    await removeDurably(state.markerPath);
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'records_delete_could_not_remove_a_covered_marker', error);
    return false;
  }
  return true;
}

/* The fields a marker's body holds, or null when it isn't a JSON object.
   Each field is checked where it is read. */
type MarkerFields = { readonly [K in keyof PendingRecordsDelete]?: unknown };

function markerFields(body: string): MarkerFields | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as MarkerFields) : null;
}

/* Deletes the copies of a store's database that hold its records: the factory
   backup and its temp, and the pre-migration backup, which stays only while a
   restore is still owed from it. Returns whether none is left for another
   reason. */
function discardLeftoverBackups(database: string): boolean {
  const discarded = removeCopies(
    [database + FACTORY_BACKUP_SUFFIX, database + FACTORY_BACKUP_TEMP_SUFFIX],
    'records_delete_could_not_discard_a_factory_backup',
  );
  return discardMigrationBackupAfterRecordsDelete(database).status !== 'failed' && discarded;
}

/**
 * A store's records marker: none, its body, or a marker that is there but
 * can't be read (not a regular file, too large, or a read error), which a
 * restore can't write back. Only a missing file or folder reads as none.
 */
export function recordsDeleteState(storeRoot: string): RecordsDeleteState {
  const markerPath = path.join(storeRoot, PENDING_RECORDS_DELETE_MARKER);
  try {
    const stats = fs.lstatSync(markerPath, { throwIfNoEntry: false });
    if (!stats) return { kind: 'none' };
    if (!stats.isFile() || stats.size > MARKER_MAX_BYTES) return { kind: 'unreadable', markerPath };
    const fd = fs.openSync(markerPath, fs.constants.O_RDONLY | OPEN_NO_FOLLOW);
    try {
      return { kind: 'pending', markerPath, body: fs.readFileSync(fd, 'utf-8') };
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'none' };
    diagnostic(LOGGER, 'WARNING', 'records_delete_marker_unreadable', error);
    return { kind: 'unreadable', markerPath };
  }
}

/* A store's line in the unmarked list. */
function unmarkedStoreLine(accountRoot: string, storeRoot: string): string {
  return path.relative(path.resolve(accountRoot), path.resolve(storeRoot)) || '.';
}

/* The unmarked list's lines. A missing list is empty; any other failure to
   read it throws. */
function readUnmarkedStores(accountRoot: string): Set<string> {
  const file = path.join(accountRoot, UNMARKED_STORES_FILE);
  const stats = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stats) return new Set();
  if (!stats.isFile() || stats.size > UNMARKED_STORES_MAX_BYTES) throw new Error('the list of unmarked stores is not a small regular file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | OPEN_NO_FOLLOW);
  try {
    return new Set(fs.readFileSync(fd, 'utf-8').split('\n').filter(Boolean));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Whether the unmarked list names the store, as it does once an earlier
 * Delete all couldn't mark it. A list that can't be read counts as naming it,
 * so a rewrite never drops a line it couldn't see.
 *
 * Args: `accountRoot` the signed-in account's data root; `storeRoot` one of
 * its stores.
 */
export function listedAsUnmarked(accountRoot: string, storeRoot: string): boolean {
  try {
    return readUnmarkedStores(accountRoot).has(unmarkedStoreLine(accountRoot, storeRoot));
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'records_delete_could_not_read_the_unmarked_stores', error);
    return true;
  }
}

/**
 * Write the list of the account's stores Delete all still owes a marker. Each
 * Delete all writes every store it would mark before it asks the sidecar to
 * delete, which drops the other stores an earlier one listed, since this one
 * covers them all. The served store keeps the line an earlier Delete all left
 * it (listedAsUnmarked) until its own delete commits. Once it has marked, a
 * Delete all writes only the stores whose marker couldn't be written. A store
 * a failed write, a quit, or a delete the sidecar didn't answer left unmarked
 * so stays listed until a later Delete all marks it or deletes its records.
 *
 * Returns whether the list now says so. Call under the server lifecycle lock.
 * Side effects: rewrites the list at the account root through a temp file and
 * a rename, or removes it when no store is owed (removeDurably).
 */
export async function writeUnmarkedStores(accountRoot: string, owed: readonly string[]): Promise<boolean> {
  const file = path.join(accountRoot, UNMARKED_STORES_FILE);
  try {
    const lines = new Set(owed.map((root) => unmarkedStoreLine(accountRoot, root)));
    if (lines.size > 0) {
      await writeDurableMarker(file, [...lines].map((line) => `${line}\n`).join(''));
    } else {
      await removeDurably(file);
    }
    return true;
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', 'records_delete_could_not_update_the_unmarked_stores', error);
    return false;
  }
}

/**
 * The variable that names this process's own quarantine bucket to the
 * sidecar (PROCESS_QUARANTINE_BUCKET_ENV), for every spawn, whether or not
 * the bucket exists. account-data.ts gives one folder name per process
 * (QUARANTINE_ACCOUNT) to the account root of a session it can't name and to
 * the store of an organization it can't name, and this reads it from the
 * former. A bucket with that name in any account's `orgs` folder is one this
 * process can serve again, so a start that would migrate it to apply its
 * marker leaves it for a later start.
 *
 * Args: `home` is Cowork's data home (coworkHome).
 */
export function processQuarantineBucketEnv(home: string): Record<string, string> {
  return { [PROCESS_QUARANTINE_BUCKET_ENV]: path.basename(accountDataHome(home, { kind: 'unresolved' })) };
}

/**
 * The account's stores that still hold records Delete all asked to delete,
 * in the order accountStores lists them: each store that holds a marker, and
 * each store with a database that the unmarked list names. A marker that
 * says no process serves its store again reads `not-served-again`. The
 * account root's own organization is the one its claim names; every other
 * organization's store is `orgs/<organization id>` (orgStoreRoot in
 * account-data.ts). A root with no claim and a quarantine bucket name no
 * organization, so they read as null.
 *
 * Throws when the unmarked list is there but can't be read.
 */
export function pendingRecordsDeleteStores(accountRoot: string): FactoryRecordsPendingStore[] {
  const unmarked = readUnmarkedStores(accountRoot);
  const pending: FactoryRecordsPendingStore[] = [];
  for (const root of accountStores(accountRoot)) {
    const marker = recordsDeleteState(root);
    const orgId = storeOrgId(accountRoot, root);
    if (marker.kind === 'pending' && markerFields(marker.body)?.served_again === false) {
      pending.push({ orgId, state: 'not-served-again' });
    } else if (marker.kind !== 'none') {
      pending.push({ orgId, state: 'marked' });
    } else if (unmarked.has(unmarkedStoreLine(accountRoot, root)) && fs.existsSync(path.join(root, STORE_DATABASE_FILE))) {
      pending.push({ orgId, state: 'unmarked' });
    }
  }
  return pending;
}

function storeOrgId(accountRoot: string, storeRoot: string): string | null {
  if (storeRoot === accountRoot) {
    const claim = readOrgClaim(accountRoot);
    return claim.kind === 'claimed' ? claim.orgId : null;
  }
  const segment = path.basename(storeRoot);
  return segment.startsWith(QUARANTINE_PREFIX) ? null : segment;
}
