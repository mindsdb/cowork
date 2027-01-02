import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The restore and cleanup of a store's pre-migration backup, run against a real
// directory so the file work is the shipped one. The decisions themselves are
// tested in update-logic.test.ts.
import {
  MIGRATION_BACKUP_SUFFIX,
  MIGRATION_BACKUP_TEMP_SUFFIX,
  MIGRATION_RESTORE_INTENT_SUFFIX,
  cleanUpMigrationBackup,
  databasePathFromSpawnEnv,
  finishInterruptedRestore,
  markerTempPath,
  migrationSpawnOf,
  migrationTargetFromEnv,
  restoreMigrationBackup,
  writeDurableMarker,
  type MigrationSpawn,
} from './migration-backup';
import {
  PENDING_CLEAR_MARKER,
  credentialClearState,
  hasPendingCredentialClear,
  markStoresForCredentialClear,
} from './pending-credential-clear';
import { PENDING_RECORDS_DELETE_MARKER, pendingRecordsDeleteJson } from '../shared/factory-contract';
import { recordsDeleteState } from './pending-records-delete';

let dir: string;
let db: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-migration-backup-'));
  db = path.join(dir, 'cowork.db');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (file: string): string => fs.readFileSync(file, 'utf8');
const exists = (file: string): boolean => fs.existsSync(file);
const identity = (file: string) => {
  const stats = fs.lstatSync(file, { bigint: true });
  return { ino: stats.ino, size: stats.size, mtimeNs: stats.mtimeNs };
};
const SIDE_FILES = ['-journal', '-wal', '-shm'];
const backup = (): string => db + MIGRATION_BACKUP_SUFFIX;
const intent = (): string => db + MIGRATION_RESTORE_INTENT_SUFFIX;
const marker = (): string => path.join(dir, PENDING_CLEAR_MARKER);
const recordsMarker = (): string => path.join(dir, PENDING_RECORDS_DELETE_MARKER);
const RECORDS_MARKER = pendingRecordsDeleteJson('user-1', new Date('2026-12-06T12:00:00.000Z'), true);
const portFree = async (): Promise<boolean> => true;
const portHeld = async (): Promise<boolean> => false;

/* Writes the copy as cowork-server does: to the temp name, then a rename. */
function serverWritesCopy(content = 'before migration'): void {
  fs.writeFileSync(db + MIGRATION_BACKUP_TEMP_SUFFIX, content, { mode: 0o600 });
  fs.renameSync(db + MIGRATION_BACKUP_TEMP_SUFFIX, backup());
}

/* What a spawn records: the store's target, then the copy as it stands. */
function spawnServer(): MigrationSpawn {
  const target = migrationTargetFromEnv({ COWORK_HOME: dir }, credentialClearState, recordsDeleteState);
  return migrationSpawnOf(target!)!;
}

/* A start whose server copied `cowork.db`, migrated it and died with its
   companions on disk. */
function failedMigration(): void {
  if (!exists(db)) fs.writeFileSync(db, 'before migration', { mode: 0o600 });
  serverWritesCopy(read(db));
  fs.writeFileSync(db, 'migrated', { mode: 0o600 });
  for (const suffix of SIDE_FILES) fs.writeFileSync(db + suffix, `hot${suffix}`);
}

/* The state a restore owed while the server may still hold the database
   leaves: steps 1 and 2 done, the migrated database and its journal intact. */
async function oweRestore(): Promise<MigrationSpawn> {
  const spawn = spawnServer();
  failedMigration();
  await expect(restoreMigrationBackup(spawn, 'start-failed', false, credentialClearState))
    .resolves.toEqual({ status: 'failed', reason: 'server-not-stopped' });
  return spawn;
}

describe('the file names cowork-server shares', () => {
  it('pins the backup, its temp, and the restore intent', () => {
    // cowork-server's cowork/db/migration_backup.py writes and reads the same three.
    expect(MIGRATION_BACKUP_SUFFIX).toBe('.pre-migration');
    expect(MIGRATION_BACKUP_TEMP_SUFFIX).toBe('.pre-migration.tmp');
    expect(MIGRATION_RESTORE_INTENT_SUFFIX).toBe('.pre-migration.restoring');
  });
});

describe('databasePathFromSpawnEnv', () => {
  const abs = path.join(os.tmpdir(), 'orgs', 'org-b', 'cowork.db');

  it('reads a SQLite DATABASE_URI first, as orgStoreEnv builds it', () => {
    expect(databasePathFromSpawnEnv({ DATABASE_URI: `sqlite:///${abs}`, COWORK_HOME: '/elsewhere' })).toBe(abs);
    expect(databasePathFromSpawnEnv({ DATABASE_URI: `sqlite+pysqlite:///${abs}` })).toBe(abs);
  });

  it('names no file for a database the server takes no backup of', () => {
    expect(databasePathFromSpawnEnv({ DATABASE_URI: 'postgresql://user@host/cowork' })).toBeNull();
    expect(databasePathFromSpawnEnv({ DATABASE_URI: 'sqlite:///:memory:' })).toBeNull();
    expect(databasePathFromSpawnEnv({ DATABASE_URI: `sqlite:///${abs}?mode=ro` })).toBeNull();
    expect(databasePathFromSpawnEnv({ DATABASE_URI: 'sqlite:///relative/cowork.db' })).toBeNull();
  });

  it('falls back to COWORK_HOME, then to the server\'s default home', () => {
    expect(databasePathFromSpawnEnv({ COWORK_HOME: dir })).toBe(path.join(dir, 'cowork.db'));
    expect(databasePathFromSpawnEnv({})).toBe(path.join(os.homedir(), '.cowork', 'cowork.db'));
    expect(databasePathFromSpawnEnv({ COWORK_HOME: 'relative-home' })).toBeNull();
  });
});

describe('migrationSpawnOf', () => {
  it('records the copy that is there before the spawn, or none', () => {
    const target = migrationTargetFromEnv({ COWORK_HOME: dir }, credentialClearState, recordsDeleteState)!;
    expect(migrationSpawnOf(target)).toEqual({ ...target, copyAtSpawn: null });

    serverWritesCopy();

    expect(migrationSpawnOf(target)?.copyAtSpawn).toEqual(identity(backup()));
  });
});

describe('restoreMigrationBackup after a failed start', () => {
  it('renames the copy over the database, removes its journal, WAL and shared memory, and leaves no copy or intent', async () => {
    const spawn = spawnServer();
    failedMigration();
    const copy = identity(backup());

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
    expect(identity(db)).toEqual(copy);
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(false);
    expect(exists(backup())).toBe(false);
    expect(exists(intent())).toBe(false);
    if (process.platform !== 'win32') expect(fs.statSync(db).mode & 0o777).toBe(0o600);
  });

  it('needs no room for another copy: the database becomes the copy\'s own file', async () => {
    const spawn = spawnServer();
    fs.writeFileSync(db, Buffer.alloc(4 * 1024 * 1024, 7), { mode: 0o600 });
    failedMigration();
    const copy = identity(backup());

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    /* The same inode, size and time: nothing was copied, so a disk with no
       space left for a second copy restores all the same. */
    expect(identity(db)).toEqual(copy);
    expect(fs.readdirSync(dir)).toEqual(['cowork.db']);
  });

  it('restores after the updater rejects the build it stopped', async () => {
    const spawn = spawnServer();
    failedMigration();

    await expect(restoreMigrationBackup(spawn, 'update-rejected', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
  });

  it('never restores the copy that was there at the spawn, even one dated after it', async () => {
    fs.writeFileSync(db, 'current', { mode: 0o600 });
    serverWritesCopy('an older update\'s copy');
    // A clock that ran ahead when the leftover was written.
    const ahead = new Date(Date.now() + 86_400_000);
    fs.utimesSync(backup(), ahead, ahead);
    const spawn = spawnServer();
    for (const suffix of SIDE_FILES) fs.writeFileSync(db + suffix, `hot${suffix}`);

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState))
      .resolves.toEqual({ status: 'not-needed', reason: 'stale' });

    expect(read(db)).toBe('current');
    expect(read(backup())).toBe('an older update\'s copy');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
  });

  it('restores a copy this start wrote, even one dated before the spawn', async () => {
    fs.writeFileSync(db, 'before migration', { mode: 0o600 });
    serverWritesCopy('an older update\'s copy');
    const spawn = spawnServer();
    failedMigration();
    // A clock that stepped back while this start ran.
    const behind = new Date(Date.now() - 86_400_000);
    fs.utimesSync(backup(), behind, behind);

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
  });

  it.skipIf(process.platform === 'win32')('refuses a backup that is a link, and leaves its target alone', async () => {
    const spawn = spawnServer();
    failedMigration();
    const elsewhere = path.join(dir, 'planted.db');
    fs.writeFileSync(elsewhere, 'planted');
    fs.rmSync(backup());
    fs.symlinkSync(elsewhere, backup());

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState))
      .resolves.toEqual({ status: 'not-needed', reason: 'not-regular-file' });

    expect(read(db)).toBe('migrated');
    expect(read(elsewhere)).toBe('planted');
    expect(exists(intent())).toBe(false);
  });

  it('owes the restore while the server may still hold the database, and the next spawn finishes it', async () => {
    fs.writeFileSync(marker(), '');
    const spawn = spawnServer();
    failedMigration();
    fs.rmSync(marker());

    await expect(restoreMigrationBackup(spawn, 'start-failed', false, credentialClearState))
      .resolves.toEqual({ status: 'failed', reason: 'server-not-stopped' });

    // Steps 1 and 2 only: the marker and the intent, nothing the server reads.
    expect(hasPendingCredentialClear(dir)).toBe(true);
    const copy = identity(backup());
    expect(JSON.parse(read(intent()))).toEqual({ ino: `${copy.ino}`, size: `${copy.size}`, mtimeNs: `${copy.mtimeNs}` });
    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
    // Neither a successful start nor a sign-out deletes a copy a restore is owed from.
    expect(cleanUpMigrationBackup(db, { kind: 'start-succeeded', held: false })).toEqual({ status: 'kept', reason: 'restore-intent' });

    await expect(finishInterruptedRestore(db, portFree)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(false);
    expect(exists(backup())).toBe(false);
    expect(exists(intent())).toBe(false);
  });

  it('writes the pending credential clear marker again when the store had one at spawn', async () => {
    fs.writeFileSync(marker(), '');
    const spawn = spawnServer();
    failedMigration();
    // The server consumed the marker and cleared the keys before it failed.
    fs.rmSync(marker());

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(hasPendingCredentialClear(dir)).toBe(true);
  });

  it('writes the marker again when a sign-out marked the store during the start', async () => {
    const spawn = spawnServer();
    expect(spawn.credentialClearAtSpawn.marked).toBe(false);
    // The sign-out lands while the server imports, before it copies the database.
    markStoresForCredentialClear([dir], null);
    failedMigration();
    // The server copied the keys, then consumed the marker and cleared them.
    fs.rmSync(marker());

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(hasPendingCredentialClear(dir)).toBe(true);
  });

  it('writes no marker for a store nobody marked', async () => {
    const spawn = spawnServer();
    failedMigration();

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(hasPendingCredentialClear(dir)).toBe(false);
  });

  it('writes the records delete marker again, with its body, when the store had one at spawn', async () => {
    fs.writeFileSync(recordsMarker(), RECORDS_MARKER);
    const spawn = spawnServer();
    expect(spawn.recordsDeleteAtSpawn).toEqual({ kind: 'pending', markerPath: recordsMarker(), body: RECORDS_MARKER });
    failedMigration();
    // The server deleted the records and consumed the marker before it failed.
    fs.rmSync(recordsMarker());

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
    expect(read(recordsMarker())).toBe(RECORDS_MARKER);
    expect(fs.statSync(recordsMarker()).mode & 0o777).toBe(0o600);
  });

  it('writes the records delete marker again before it owes a restore', async () => {
    fs.writeFileSync(recordsMarker(), RECORDS_MARKER);
    const spawn = spawnServer();
    failedMigration();
    fs.rmSync(recordsMarker());

    await expect(restoreMigrationBackup(spawn, 'start-failed', false, credentialClearState))
      .resolves.toEqual({ status: 'failed', reason: 'server-not-stopped' });

    expect(read(recordsMarker())).toBe(RECORDS_MARKER);
    expect(exists(intent())).toBe(true);
  });

  it('writes no records delete marker for a store that had none at spawn', async () => {
    const spawn = spawnServer();
    expect(spawn.recordsDeleteAtSpawn).toEqual({ kind: 'none' });
    failedMigration();

    await expect(restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState)).resolves.toEqual({ status: 'restored' });

    expect(exists(recordsMarker())).toBe(false);
  });

  it('restores nothing when the records delete marker at spawn could not be read', async () => {
    fs.mkdirSync(recordsMarker());
    const spawn = spawnServer();
    expect(spawn.recordsDeleteAtSpawn).toEqual({ kind: 'unreadable', markerPath: recordsMarker() });
    failedMigration();

    const result = await restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState);

    expect(result).toMatchObject({ status: 'failed', reason: 'marker' });
    expect(read(db)).toBe('migrated');
    expect(read(backup())).toBe('before migration');
    expect(exists(intent())).toBe(false);
  });

  it('removes an intent it could not finish writing, so a full disk never blocks a later spawn', async () => {
    const spawn = spawnServer();
    failedMigration();
    const probe = await fs.promises.open(db, 'r');
    const fileHandle = Object.getPrototypeOf(probe) as { writeFile: (...args: unknown[]) => Promise<void> };
    await probe.close();
    vi.spyOn(fileHandle, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));

    const result = await restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState);

    expect(result).toMatchObject({ status: 'failed', reason: 'intent', error: 'no space left on device' });
    expect(exists(intent())).toBe(false);
    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
    await expect(finishInterruptedRestore(db, portHeld)).resolves.toEqual({ status: 'not-needed', reason: 'no-restore-intent' });
  });

  it.skipIf(process.platform === 'win32')('leaves the intent when the rename fails, so the next spawn finishes it', async () => {
    const spawn = spawnServer();
    failedMigration();
    // A folder where the database should be makes the rename fail with EISDIR.
    fs.rmSync(db);
    fs.mkdirSync(db);

    const result = await restoreMigrationBackup(spawn, 'start-failed', true, credentialClearState);

    expect(result).toMatchObject({ status: 'failed', reason: 'replace' });
    expect(exists(intent())).toBe(true);
    expect(read(backup())).toBe('before migration');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(false);

    fs.rmdirSync(db);
    await expect(finishInterruptedRestore(db, portFree)).resolves.toEqual({ status: 'restored' });
    expect(read(db)).toBe('before migration');
  });
});

describe('finishInterruptedRestore before a spawn', () => {
  /* Each state a crash can leave once the intent is on disk, from the steps
     the restore had done. */
  const crashes: Array<{ after: string; crash: () => void }> = [
    { after: 'writing the intent', crash: () => {} },
    { after: 'deleting the journal only', crash: () => fs.rmSync(db + '-journal') },
    { after: 'deleting the side files', crash: () => { for (const suffix of SIDE_FILES) fs.rmSync(db + suffix); } },
    {
      after: 'the rename',
      crash: () => {
        for (const suffix of SIDE_FILES) fs.rmSync(db + suffix);
        fs.renameSync(backup(), db);
      },
    },
  ];

  it.each(crashes)('finishes a restore that stopped after $after', async ({ crash }) => {
    await oweRestore();
    crash();

    await expect(finishInterruptedRestore(db, portFree)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(false);
    expect(exists(backup())).toBe(false);
    expect(exists(intent())).toBe(false);
  });

  it('refuses the spawn while it cannot prove the port free, and writes nothing', async () => {
    await oweRestore();
    const proveServerStopped = vi.fn(portHeld);

    await expect(finishInterruptedRestore(db, proveServerStopped))
      .resolves.toEqual({ status: 'failed', reason: 'server-not-stopped' });

    expect(proveServerStopped).toHaveBeenCalledOnce();
    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
    expect(exists(intent())).toBe(true);
  });

  it('refuses the spawn when the intent cannot be read', async () => {
    await oweRestore();
    fs.writeFileSync(intent(), '{"ino": "4');

    await expect(finishInterruptedRestore(db, portFree)).resolves.toEqual({ status: 'failed', reason: 'intent-unreadable' });

    expect(read(db)).toBe('migrated');
    expect(exists(backup())).toBe(true);
  });

  it('refuses the spawn when the copy is gone and the database is not it', async () => {
    await oweRestore();
    fs.rmSync(backup());

    await expect(finishInterruptedRestore(db, portFree)).resolves.toEqual({ status: 'failed', reason: 'backup-missing' });

    expect(read(db)).toBe('migrated');
    expect(exists(intent())).toBe(true);
  });

  it('refuses the spawn when another copy replaced the one the intent recorded', async () => {
    await oweRestore();
    serverWritesCopy('a later copy');

    await expect(finishInterruptedRestore(db, portFree)).resolves.toEqual({ status: 'failed', reason: 'backup-changed' });

    expect(read(db)).toBe('migrated');
    expect(read(backup())).toBe('a later copy');
  });

  it('does nothing when no restore is owed, and never looks up the port', async () => {
    const spawn = spawnServer();
    failedMigration();
    const proveServerStopped = vi.fn(portFree);

    await expect(finishInterruptedRestore(spawn.databasePath, proveServerStopped))
      .resolves.toEqual({ status: 'not-needed', reason: 'no-restore-intent' });

    expect(proveServerStopped).not.toHaveBeenCalled();
    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
  });
});

describe('cleanUpMigrationBackup', () => {
  beforeEach(() => {
    fs.writeFileSync(db, 'current');
    fs.writeFileSync(backup(), 'backup');
    fs.writeFileSync(db + MIGRATION_BACKUP_TEMP_SUFFIX, 'partial backup');
  });

  it('deletes the backup and a stale temp after a start nothing holds', () => {
    expect(cleanUpMigrationBackup(db, { kind: 'start-succeeded', held: false })).toEqual({ status: 'discarded' });

    expect(exists(backup())).toBe(false);
    expect(exists(db + MIGRATION_BACKUP_TEMP_SUFFIX)).toBe(false);
    expect(read(db)).toBe('current');
  });

  it('keeps the backup the updater holds until it accepts the build', () => {
    expect(cleanUpMigrationBackup(db, { kind: 'start-succeeded', held: true })).toEqual({ status: 'kept', reason: 'held' });
    expect(exists(backup())).toBe(true);

    expect(cleanUpMigrationBackup(db, { kind: 'update-accepted' })).toEqual({ status: 'discarded' });
    expect(exists(backup())).toBe(false);
  });

  it('deletes the backup and its temp after a records delete', () => {
    expect(cleanUpMigrationBackup(db, { kind: 'records-deleted' })).toEqual({ status: 'discarded' });

    expect(exists(backup())).toBe(false);
    expect(exists(db + MIGRATION_BACKUP_TEMP_SUFFIX)).toBe(false);
  });

  it('keeps a backup an owed restore still needs', () => {
    fs.writeFileSync(intent(), 'intent');

    expect(cleanUpMigrationBackup(db, { kind: 'signed-out' })).toEqual({ status: 'kept', reason: 'restore-intent' });

    expect(exists(backup())).toBe(true);
  });
});

describe('writeDurableMarker', () => {
  it.skipIf(process.platform === 'win32')('flushes the marker before its rename, and the folder after it', async () => {
    fs.writeFileSync(db, 'current');
    const probe = await fs.promises.open(db, 'r');
    const fileHandle = Object.getPrototypeOf(probe) as { sync: (this: fs.promises.FileHandle) => Promise<void> };
    await probe.close();
    const realSync = fileHandle.sync;
    const steps: string[] = [];
    vi.spyOn(fileHandle, 'sync').mockImplementation(async function (this: fs.promises.FileHandle) {
      const what = fs.fstatSync(this.fd).isDirectory() ? 'folder' : 'file';
      steps.push(`${what} synced, marker ${exists(recordsMarker()) ? 'in place' : 'not yet'}`);
      return realSync.call(this);
    });

    await writeDurableMarker(recordsMarker(), RECORDS_MARKER);

    expect(steps).toEqual(['file synced, marker not yet', 'folder synced, marker in place']);
    expect(read(recordsMarker())).toBe(RECORDS_MARKER);
    expect(fs.statSync(recordsMarker()).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).sort()).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db']);
  });

  /* A crash between the temp file's create and its rename leaves it. The next
     write of that marker replaces it, so none outlives it. */
  it('replaces the temp file a crash left, and leaves none behind', async () => {
    fs.writeFileSync(markerTempPath(recordsMarker()), 'half a body');

    await writeDurableMarker(recordsMarker(), RECORDS_MARKER);

    expect(read(recordsMarker())).toBe(RECORDS_MARKER);
    expect(fs.readdirSync(dir)).toEqual([PENDING_RECORDS_DELETE_MARKER]);
  });

  it.skipIf(process.platform === 'win32')('writes no temp file through a link a crash left at its name', async () => {
    const elsewhere = path.join(dir, 'elsewhere');
    fs.writeFileSync(elsewhere, 'keep');
    fs.symlinkSync(elsewhere, markerTempPath(recordsMarker()));

    await writeDurableMarker(recordsMarker(), RECORDS_MARKER);

    expect(read(elsewhere)).toBe('keep');
    expect(read(recordsMarker())).toBe(RECORDS_MARKER);
    expect(fs.readdirSync(dir).sort()).toEqual([PENDING_RECORDS_DELETE_MARKER, 'elsewhere']);
  });
});
