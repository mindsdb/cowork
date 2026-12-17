import { diagnostic } from '../shared/diagnostics';
/*
 * Sets a store's database aside, so the next start makes a new one.
 *
 * A person asks for this after cowork-server would not open the store
 * (ServerStartErrorKind `data-store`). The database and every file beside it
 * that belongs to it are renamed to a new base name in the same folder, and
 * nothing is deleted or overwritten:
 *
 *   cowork.db                          cowork.db.set-aside-<stamp>
 *   cowork.db-journal, -wal, -shm      cowork.db.set-aside-<stamp>-journal, ...
 *   cowork.db.pre-migration            cowork.db.set-aside-<stamp>.pre-migration
 *   cowork.db.pre-migration.tmp        cowork.db.set-aside-<stamp>.pre-migration.tmp
 *   cowork.db.pre-migration.restoring  cowork.db.set-aside-<stamp>.pre-migration.restoring
 *
 * SQLite's companions keep their suffixes after the new name, so the
 * set-aside database still opens with them. The pre-migration files
 * (migration-backup.ts) go too: left in place, a restore an earlier start
 * owes would put the old database back over the new one.
 *
 * Nothing is renamed unless every file that is there is a regular file the
 * current user owns and no set-aside name is taken. The database is renamed
 * last. A rename that fails puts the files already renamed back under their
 * names. startFreshDataStore in server-process.ts calls this under the
 * lifecycle lock with no server running; this module starts and stops nothing.
 */

import * as fs from 'fs';
import * as path from 'path';
import { setAsideSuffix, type DataStoreStartFreshRefusal } from '../shared/data-store-recovery';
import { retryOnTransientLock } from './fs-retry';
import {
  MIGRATION_BACKUP_SUFFIX,
  MIGRATION_BACKUP_TEMP_SUFFIX,
  MIGRATION_RESTORE_INTENT_SUFFIX,
  RESTORE_LOCK_RETRY,
  SQLITE_SIDE_FILE_SUFFIXES,
  flushDirectory,
  lstatIfPresent,
  ownedByCurrentUser,
} from './migration-backup';

/* The files that go with a database, in the order they are renamed, and the
   database itself ('') last. With SQLite's companions gone first, a rename
   that stops part-way never leaves a new, empty database beside the old
   one's write-ahead log, which SQLite deletes when it opens an empty
   database. The restore intent goes before the backup it names: a backup
   with no intent is never restored, while an intent with no backup refuses
   every spawn (decideMigrationRestore in update-logic.ts). */
const SET_ASIDE_ORDER = [
  ...SQLITE_SIDE_FILE_SUFFIXES,
  MIGRATION_RESTORE_INTENT_SUFFIX,
  MIGRATION_BACKUP_SUFFIX,
  MIGRATION_BACKUP_TEMP_SUFFIX,
  '',
] as const;

/** Why the store's files were not set aside. `rename-incomplete` alone means
 *  a file changed its name; every other reason left the folder as it was. */
export type SetAsideFailure = Extract<
  DataStoreStartFreshRefusal,
  'store-missing' | 'not-regular-file' | 'not-owned' | 'target-exists' | 'inspect-failed' | 'rename-failed' | 'rename-incomplete'
>;

export type SetAsideResult =
  /** `setAside` is the database's new file name, beside where it was. */
  | { readonly ok: true; readonly setAside: string }
  | { readonly ok: false; readonly reason: SetAsideFailure; readonly detail?: string };

interface Rename {
  readonly from: string;
  readonly to: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refused(reason: SetAsideFailure, error?: unknown): SetAsideResult {
  diagnostic(
    'main.data-store-set-aside', 'ERROR', `data_store_set_aside_refused_${reason.replace(/-/g, '_')}`,
    ...(error === undefined ? [] : [error]),
  );
  return error === undefined ? { ok: false, reason } : { ok: false, reason, detail: errorText(error) };
}

/* The renames a set-aside to `base` makes, or why it makes none. Reads every
   file without following a link, and throws what lstatIfPresent throws. */
function planRenames(databasePath: string, base: string): Rename[] | SetAsideFailure {
  if (!lstatIfPresent(databasePath)) return 'store-missing';
  const renames: Rename[] = [];
  for (const suffix of SET_ASIDE_ORDER) {
    /* A file left under a set-aside name would pass for part of this store,
       even where the store has no such file to move. */
    if (lstatIfPresent(base + suffix)) return 'target-exists';
    const stats = lstatIfPresent(databasePath + suffix);
    if (!stats) continue;
    if (!stats.isFile()) return 'not-regular-file';
    if (!ownedByCurrentUser(stats)) return 'not-owned';
    renames.push({ from: databasePath + suffix, to: base + suffix });
  }
  return renames;
}

/* Put renamed files back under their names, last renamed first. False when
   one could not be moved back. */
async function undo(renames: readonly Rename[]): Promise<boolean> {
  let undone = true;
  for (const rename of [...renames].reverse()) {
    try {
      await retryOnTransientLock(() => fs.renameSync(rename.to, rename.from), RESTORE_LOCK_RETRY);
    } catch (error) {
      undone = false;
      diagnostic('main.data-store-set-aside', 'ERROR', 'data_store_set_aside_could_not_move_a_file_back', error);
    }
  }
  return undone;
}

/**
 * Rename the store's database and the files beside it to a set-aside name
 * stamped with `now`. Call under the lifecycle lock, with no server running
 * or starting and any tree kill of an earlier server finished.
 */
export async function setAsideDataStore(databasePath: string, now: Date): Promise<SetAsideResult> {
  const base = databasePath + setAsideSuffix(now);
  const folder = path.dirname(databasePath);
  let plan: Rename[] | SetAsideFailure;
  try {
    plan = planRenames(databasePath, base);
  } catch (error) {
    return refused('inspect-failed', error);
  }
  if (typeof plan === 'string') return refused(plan);

  const renamed: Rename[] = [];
  try {
    for (const rename of plan) {
      await retryOnTransientLock(() => fs.renameSync(rename.from, rename.to), RESTORE_LOCK_RETRY);
      renamed.push(rename);
    }
  } catch (error) {
    const undone = await undo(renamed);
    await flushDirectory(folder);
    return refused(undone ? 'rename-failed' : 'rename-incomplete', error);
  }
  await flushDirectory(folder);
  diagnostic('main.data-store-set-aside', 'INFO', 'data_store_set_aside');
  return { ok: true, setAside: path.basename(base) };
}
