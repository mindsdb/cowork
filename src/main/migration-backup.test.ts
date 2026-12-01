import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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
  migrationTargetFromEnv,
  restoreMigrationBackup,
  type MigrationSpawn,
} from './migration-backup';
import { PENDING_CLEAR_MARKER, hasPendingCredentialClear, pendingCredentialClearMarker } from './pending-credential-clear';

let dir: string;
let db: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-migration-backup-'));
  db = path.join(dir, 'cowork.db');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (file: string): string => fs.readFileSync(file, 'utf8');
const exists = (file: string): boolean => fs.existsSync(file);
const SIDE_FILES = ['-journal', '-wal', '-shm'];

/* A store whose server migrated `cowork.db` and died with its companions on
   disk, after writing a backup at `backupAtMs`. */
function failedMigration(backupAtMs: number): void {
  fs.writeFileSync(db, 'migrated', { mode: 0o600 });
  for (const suffix of SIDE_FILES) fs.writeFileSync(db + suffix, `hot${suffix}`);
  fs.writeFileSync(db + MIGRATION_BACKUP_SUFFIX, 'before migration', { mode: 0o600 });
  const at = new Date(backupAtMs);
  fs.utimesSync(db + MIGRATION_BACKUP_SUFFIX, at, at);
}

function spawnAt(spawnedAtMs: number, pendingClearMarker: string | null = null): MigrationSpawn {
  return { databasePath: db, pendingClearMarker, spawnedAtMs };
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

describe('restoreMigrationBackup after a failed start', () => {
  it('replaces the database, removes its journal, WAL and shared memory, and keeps the backup', async () => {
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);

    await expect(restoreMigrationBackup(spawnAt(spawnedAtMs), 'start-failed', true)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(false);
    expect(read(db + MIGRATION_BACKUP_SUFFIX)).toBe('before migration');
    expect(exists(db + MIGRATION_RESTORE_INTENT_SUFFIX)).toBe(false);
    if (process.platform !== 'win32') expect(fs.statSync(db).mode & 0o777).toBe(0o600);
  });

  it('restores after the updater rejects the build it stopped', async () => {
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);

    await expect(restoreMigrationBackup(spawnAt(spawnedAtMs), 'update-rejected', true)).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
  });

  it('refuses a backup from before the spawn and writes nothing', async () => {
    const spawnedAtMs = Date.now();
    failedMigration(spawnedAtMs - 60_000);

    await expect(restoreMigrationBackup(spawnAt(spawnedAtMs), 'start-failed', true))
      .resolves.toEqual({ status: 'not-needed', reason: 'stale' });

    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('refuses a backup that is a link, and leaves its target alone', async () => {
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);
    const elsewhere = path.join(dir, 'planted.db');
    fs.writeFileSync(elsewhere, 'planted');
    fs.rmSync(db + MIGRATION_BACKUP_SUFFIX);
    fs.symlinkSync(elsewhere, db + MIGRATION_BACKUP_SUFFIX);

    await expect(restoreMigrationBackup(spawnAt(spawnedAtMs), 'start-failed', true))
      .resolves.toEqual({ status: 'not-needed', reason: 'not-regular-file' });

    expect(read(db)).toBe('migrated');
    expect(read(elsewhere)).toBe('planted');
    expect(exists(db + MIGRATION_RESTORE_INTENT_SUFFIX)).toBe(false);
  });

  it('writes nothing while the server may still hold the database', async () => {
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);
    const marker = path.join(dir, PENDING_CLEAR_MARKER);

    const result = await restoreMigrationBackup(spawnAt(spawnedAtMs, marker), 'start-failed', false);

    expect(result).toEqual({ status: 'failed', reason: 'server-not-stopped' });
    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
    expect(exists(marker)).toBe(false);
  });

  it('writes the pending credential clear marker again when the store had one at spawn', async () => {
    fs.writeFileSync(path.join(dir, PENDING_CLEAR_MARKER), '');
    const target = migrationTargetFromEnv({ COWORK_HOME: dir }, pendingCredentialClearMarker);
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);
    // The server consumed the marker and cleared the keys before it failed.
    fs.rmSync(path.join(dir, PENDING_CLEAR_MARKER));

    await expect(restoreMigrationBackup({ ...target!, spawnedAtMs }, 'start-failed', true)).resolves.toEqual({ status: 'restored' });

    expect(hasPendingCredentialClear(dir)).toBe(true);
  });

  it('writes no marker for a store that had none at spawn', async () => {
    const target = migrationTargetFromEnv({ COWORK_HOME: dir }, pendingCredentialClearMarker);
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);

    await expect(restoreMigrationBackup({ ...target!, spawnedAtMs }, 'start-failed', true)).resolves.toEqual({ status: 'restored' });

    expect(target!.pendingClearMarker).toBeNull();
    expect(hasPendingCredentialClear(dir)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('leaves the intent when the replace fails, so the next spawn finishes it', async () => {
    const spawnedAtMs = Date.now() - 5_000;
    failedMigration(spawnedAtMs + 2_000);
    // A folder where the database should be makes the rename fail with EISDIR.
    fs.rmSync(db);
    fs.mkdirSync(db);

    const result = await restoreMigrationBackup(spawnAt(spawnedAtMs), 'start-failed', true);

    expect(result).toMatchObject({ status: 'failed', reason: 'replace' });
    expect(read(db + MIGRATION_RESTORE_INTENT_SUFFIX)).toBe('before migration');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(false);

    fs.rmdirSync(db);
    await expect(finishInterruptedRestore({ databasePath: db, pendingClearMarker: null })).resolves.toEqual({ status: 'restored' });
    expect(read(db)).toBe('before migration');
  });
});

describe('finishInterruptedRestore before a spawn', () => {
  /* The state a crash after step 2 leaves: the intent is on disk, the side
     files are gone, and the database is the migrated file without its journal. */
  function crashedAfterSideFiles(): void {
    failedMigration(Date.now() - 60_000);
    fs.writeFileSync(db + MIGRATION_RESTORE_INTENT_SUFFIX, 'before mig'); // the copy may be partial
    for (const suffix of SIDE_FILES) fs.rmSync(db + suffix);
  }

  it('finishes the restore from the kept backup', async () => {
    crashedAfterSideFiles();

    await expect(finishInterruptedRestore({ databasePath: db, pendingClearMarker: null })).resolves.toEqual({ status: 'restored' });

    expect(read(db)).toBe('before migration');
    expect(exists(db + MIGRATION_RESTORE_INTENT_SUFFIX)).toBe(false);
    expect(read(db + MIGRATION_BACKUP_SUFFIX)).toBe('before migration');
  });

  it('refuses the spawn when the kept backup is gone', async () => {
    crashedAfterSideFiles();
    fs.rmSync(db + MIGRATION_BACKUP_SUFFIX);

    await expect(finishInterruptedRestore({ databasePath: db, pendingClearMarker: null }))
      .resolves.toEqual({ status: 'failed', reason: 'backup-missing' });

    expect(read(db)).toBe('migrated');
    expect(exists(db + MIGRATION_RESTORE_INTENT_SUFFIX)).toBe(true);
  });

  it('does nothing when no restore stopped part-way', async () => {
    failedMigration(Date.now());

    await expect(finishInterruptedRestore({ databasePath: db, pendingClearMarker: null }))
      .resolves.toEqual({ status: 'not-needed', reason: 'no-restore-intent' });

    expect(read(db)).toBe('migrated');
    for (const suffix of SIDE_FILES) expect(exists(db + suffix)).toBe(true);
  });
});

describe('cleanUpMigrationBackup', () => {
  beforeEach(() => {
    fs.writeFileSync(db, 'current');
    fs.writeFileSync(db + MIGRATION_BACKUP_SUFFIX, 'backup');
    fs.writeFileSync(db + MIGRATION_BACKUP_TEMP_SUFFIX, 'partial backup');
  });

  it('deletes the backup and a stale temp after a start nothing holds', () => {
    expect(cleanUpMigrationBackup(db, { kind: 'start-succeeded', held: false })).toEqual({ status: 'discarded' });

    expect(exists(db + MIGRATION_BACKUP_SUFFIX)).toBe(false);
    expect(exists(db + MIGRATION_BACKUP_TEMP_SUFFIX)).toBe(false);
    expect(read(db)).toBe('current');
  });

  it('keeps the backup the updater holds until it accepts the build', () => {
    expect(cleanUpMigrationBackup(db, { kind: 'start-succeeded', held: true })).toEqual({ status: 'kept', reason: 'held' });
    expect(exists(db + MIGRATION_BACKUP_SUFFIX)).toBe(true);

    expect(cleanUpMigrationBackup(db, { kind: 'update-accepted' })).toEqual({ status: 'discarded' });
    expect(exists(db + MIGRATION_BACKUP_SUFFIX)).toBe(false);
  });

  it('keeps a backup an unfinished restore still needs', () => {
    fs.writeFileSync(db + MIGRATION_RESTORE_INTENT_SUFFIX, 'intent');

    expect(cleanUpMigrationBackup(db, { kind: 'signed-out' })).toEqual({ status: 'kept', reason: 'restore-intent' });

    expect(exists(db + MIGRATION_BACKUP_SUFFIX)).toBe(true);
  });
});
