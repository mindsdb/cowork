import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FACTORY_NEWER_REFUSAL, PENDING_RECORDS_DELETE_MARKER, pendingRecordsDeleteJson, restoreMarkerJson,
} from '../../shared/factory-contract';
import { SERVER_REFUSAL_PREFIX } from '../../shared/server-launch';
import { PENDING_CLEAR_MARKER } from '../pending-credential-clear';
import {
  clearFactoryStartState,
  factoryStartState,
  holdsNewerFactoryRefusal,
  noteFactoryStart,
  onFactoryStartState,
  finishInterruptedRestore,
  prepareFactoryStart,
  resetFactoryStartGuardForTests,
  settleFailedFactoryStart,
  settleStartedFactoryStart,
  type FailedStart,
} from './restore-guard';

/* The canonical marker writer stays real; one case makes it write nothing,
   as it does when its write fails (it logs and goes on). */
const credentialClear = vi.hoisted(() => ({ markWritesNothing: false }));
vi.mock('../pending-credential-clear', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pending-credential-clear')>();
  return {
    ...actual,
    markStoresForCredentialClear: (stores: string[], activeStore: string | null) => {
      if (!credentialClear.markWritesNothing) actual.markStoresForCredentialClear(stores, activeStore);
    },
  };
});

/* Every case runs on real files in a temp home, the sidecar's own layout:
   cowork.db with its companion files and the backup beside it. */

const MIGRATED = 'migrated database the new build broke';
const BACKUP = 'database as it was before the migration';
const EXIT_MESSAGE = 'The backend exited while starting up (code 1) after 2.1s. cowork-server: factory migration 0043 failed: OperationalError';

/* The sidecar's lines (cowork-server's cowork/factory/contract.py and the
   migration runner print them; Python can't be imported here). */
const MIGRATION_FAILED: FailedStart = {
  output: `INFO starting\n${SERVER_REFUSAL_PREFIX}factory migration 0043 failed: OperationalError\n`,
  exitMessage: EXIT_MESSAGE,
  sidecarExited: true,
};
const NEWER_DATA: FailedStart = {
  output: `INFO starting\n${SERVER_REFUSAL_PREFIX}${FACTORY_NEWER_REFUSAL}: 4af18a03 (revision 0044). `
    + 'Update this checkout to the newest factory-m0 commit and run make dev again.\n',
  exitMessage: 'The backend exited while starting up (code 1) after 1.0s.',
  sidecarExited: true,
};

let home: string;
const database = () => path.join(home, 'cowork.db');
const backup = () => `${database()}.factory-backup`;
const marker = () => `${database()}.restored`;
const restoreTemp = () => `${database()}.factory-restore.tmp`;
const setAside = (suffix: string) => `${database()}${suffix}.factory-restore-old`;
const credentialMarker = () => path.join(home, PENDING_CLEAR_MARKER);
const recordsMarker = () => path.join(home, PENDING_RECORDS_DELETE_MARKER);
const RECORDS_MARKER = pendingRecordsDeleteJson('user-1', new Date('2026-12-06T12:00:00.000Z'), true);
const read = (file: string) => fs.readFileSync(file, 'utf-8');

/* A start noted ten seconds ago, so files can be dated before or after it. */
function noteStart() {
  return noteFactoryStart({ COWORK_HOME: home }, Date.now() - 10_000);
}

function writeDated(file: string, content: string, mtimeMs: number): void {
  fs.writeFileSync(file, content);
  fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
}

function writeMigratedDatabase(): void {
  fs.writeFileSync(database(), MIGRATED);
  fs.writeFileSync(`${database()}-journal`, 'hot journal from the migration');
  fs.writeFileSync(`${database()}-wal`, 'wal frames from the migration');
  fs.writeFileSync(`${database()}-shm`, 'shm index');
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-restore-'));
  resetFactoryStartGuardForTests();
  credentialClear.markWritesNothing = false;
});

afterEach(() => {
  if (fs.existsSync(backup())) fs.chmodSync(backup(), 0o600);
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a failed start', () => {
  it('never restores over data from a newer factory build, and says so', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, NEWER_DATA);

    expect(read(database())).toBe(MIGRATED);
    expect(fs.existsSync(`${database()}-wal`)).toBe(true);
    expect(fs.existsSync(marker())).toBe(false);
    expect(factoryStartState()).toEqual({ kind: 'newer-commit' });
  });

  it('restores a backup this start wrote, drops the companion files and leaves the marker', async () => {
    const seen = vi.fn();
    onFactoryStartState(seen);
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    const before = Date.now();

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(BACKUP);
    for (const suffix of ['-journal', '-wal', '-shm']) {
      expect(fs.existsSync(`${database()}${suffix}`)).toBe(false);
    }
    /* Only the database, the kept backup and the marker remain. */
    expect(fs.readdirSync(home).sort()).toEqual(['cowork.db', 'cowork.db.factory-backup', 'cowork.db.restored']);
    expect(read(backup())).toBe(BACKUP);
    const { restored_at: restoredAt } = JSON.parse(read(marker())) as { restored_at: string };
    expect(restoredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(restoredAt)).toBeGreaterThanOrEqual(before - 1);
    expect(factoryStartState()).toEqual({ kind: 'restored', exitMessage: EXIT_MESSAGE });
    expect(seen).toHaveBeenCalledOnce();
    expect(seen).toHaveBeenCalledWith({ kind: 'restored', exitMessage: EXIT_MESSAGE });
  });

  it('syncs the marker to disk before the marker takes its name', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    const steps: string[] = [];
    const realOpen = fs.promises.open.bind(fs.promises);
    const realRename = fs.promises.rename.bind(fs.promises);
    const open = vi.spyOn(fs.promises, 'open').mockImplementation(async (file, flags, mode) => {
      const handle = await realOpen(file, flags, mode);
      if (String(file) === `${marker()}.tmp`) {
        const sync = handle.sync.bind(handle);
        const writeFile = handle.writeFile.bind(handle);
        handle.sync = async () => { steps.push('sync'); await sync(); };
        handle.writeFile = (async (...args: Parameters<typeof writeFile>) => { steps.push('write'); await writeFile(...args); }) as typeof handle.writeFile;
      }
      return handle;
    });
    const rename = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from) === `${marker()}.tmp`) steps.push('rename');
      return realRename(from, to);
    });
    try {
      await settleFailedFactoryStart(start, MIGRATION_FAILED);
    } finally {
      open.mockRestore();
      rename.mockRestore();
    }

    expect(steps).toEqual(['write', 'sync', 'rename']);
    expect(read(database())).toBe(BACKUP);
  });

  it('never restores a backup from an earlier launch', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs - 60_000);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(MIGRATED);
    expect(fs.existsSync(`${database()}-journal`)).toBe(true);
    expect(fs.existsSync(marker())).toBe(false);
    expect(factoryStartState()).toBeNull();
  });

  it('changes nothing without a backup, so the failure shows as it always has', async () => {
    const seen = vi.fn();
    onFactoryStartState(seen);
    const start = noteStart();
    writeMigratedDatabase();

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(MIGRATED);
    expect(fs.readdirSync(home).sort()).toEqual(['cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal']);
    expect(factoryStartState()).toBeNull();
    expect(seen).not.toHaveBeenCalled();
  });

  it('keeps an earlier restore, with the new failure text, when the next failure has no backup of its own', async () => {
    const first = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, first.startedAtMs + 1_000);
    await settleFailedFactoryStart(first, MIGRATION_FAILED);
    expect(factoryStartState()?.kind).toBe('restored');

    /* Try again fails before the sidecar takes a backup: the kept backup is
       now older than the new start, and the database is still the restored one. */
    const retryExit = 'The backend exited while starting up (code 1) after 0.4s.';
    const retry = noteFactoryStart({ COWORK_HOME: home }, Date.now() + 1_000);
    await settleFailedFactoryStart(retry, { ...MIGRATION_FAILED, exitMessage: retryExit });

    expect(factoryStartState()).toEqual({ kind: 'restored', exitMessage: retryExit });
    expect(read(database())).toBe(BACKUP);
  });

  it('never writes over a database while the sidecar may still hold it', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, { ...MIGRATION_FAILED, sidecarExited: false });

    expect(read(database())).toBe(MIGRATED);
    expect(fs.existsSync(marker())).toBe(false);
    expect(factoryStartState()).toBeNull();
  });

  it('leaves a store it cannot name alone, and still reports newer data', async () => {
    const start = noteFactoryStart({ DATABASE_URI: 'postgresql://db.internal/cowork' });
    expect(start.databasePath).toBeNull();
    expect(start.pendingCredentialClear).toBe(false);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);
    expect(factoryStartState()).toBeNull();

    await settleFailedFactoryStart(start, NEWER_DATA);
    expect(factoryStartState()).toEqual({ kind: 'newer-commit' });
  });
});

describe("a restore after a start that consumed a sign-out's credential clear", () => {
  it('marks the store again, so the next start clears the keys the backup brought back', async () => {
    fs.writeFileSync(credentialMarker(), '');
    const start = noteStart();
    expect(start.pendingCredentialClear).toBe(true);
    /* The sidecar took the backup, then cleared the keys and consumed the marker. */
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    fs.rmSync(credentialMarker());

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(BACKUP);
    expect(fs.existsSync(credentialMarker())).toBe(true);
    expect(factoryStartState()).toEqual({ kind: 'restored', exitMessage: EXIT_MESSAGE });
  });

  it('marks nothing when no clear was pending at the start', async () => {
    const start = noteStart();
    expect(start.pendingCredentialClear).toBe(false);
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(BACKUP);
    expect(fs.existsSync(credentialMarker())).toBe(false);
  });

  it('restores nothing when the store cannot be marked again', async () => {
    fs.writeFileSync(credentialMarker(), '');
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    fs.rmSync(credentialMarker());
    credentialClear.markWritesNothing = true;

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(MIGRATED);
    expect(fs.readdirSync(home).sort()).toEqual([
      'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal', 'cowork.db.factory-backup',
    ]);
    expect(factoryStartState()).toBeNull();
  });
});

describe('a restore after a start that applied a records delete', () => {
  it('writes the marker again with its body, so the next start deletes the records the backup brought back', async () => {
    fs.writeFileSync(recordsMarker(), RECORDS_MARKER);
    const start = noteStart();
    expect(start.pendingRecordsDelete).toEqual({ kind: 'pending', markerPath: recordsMarker(), body: RECORDS_MARKER });
    /* The sidecar took the backup, then deleted the records and consumed the marker. */
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    fs.rmSync(recordsMarker());

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(BACKUP);
    expect(read(recordsMarker())).toBe(RECORDS_MARKER);
    expect(fs.statSync(recordsMarker()).mode & 0o777).toBe(0o600);
    expect(factoryStartState()).toEqual({ kind: 'restored', exitMessage: EXIT_MESSAGE });
  });

  it('writes no marker when none was pending at the start', async () => {
    const start = noteStart();
    expect(start.pendingRecordsDelete).toEqual({ kind: 'none' });
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(BACKUP);
    expect(fs.existsSync(recordsMarker())).toBe(false);
  });

  it('restores nothing when the marker at the start could not be read', async () => {
    fs.mkdirSync(recordsMarker());
    const start = noteStart();
    expect(start.pendingRecordsDelete).toEqual({ kind: 'unreadable', markerPath: recordsMarker() });
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(MIGRATED);
    expect(fs.readdirSync(home).sort()).toEqual([
      '.pending-records-delete', 'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal', 'cowork.db.factory-backup',
    ]);
    expect(factoryStartState()).toBeNull();
  });
});

describe('a restore that fails', () => {
  /* Root reads a 0o000 file anyway, so the injected failure would not happen. */
  it.skipIf(process.getuid?.() === 0)('leaves cowork.db untouched when the copy fails', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    /* The failure is injected on the read only: the backup can't be opened. */
    fs.chmodSync(backup(), 0o000);

    await expect(settleFailedFactoryStart(start, MIGRATION_FAILED)).resolves.toBeUndefined();

    expect(read(database())).toBe(MIGRATED);
    expect(read(`${database()}-journal`)).toBe('hot journal from the migration');
    expect(read(`${database()}-wal`)).toBe('wal frames from the migration');
    expect(read(`${database()}-shm`)).toBe('shm index');
    expect(fs.readdirSync(home).sort()).toEqual([
      'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal', 'cowork.db.factory-backup',
    ]);
    expect(factoryStartState()).toBeNull();
  });

  it('leaves cowork.db untouched when the restore marker cannot be written', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    /* A directory where the marker goes makes the marker's rename fail. */
    fs.mkdirSync(marker());

    await expect(settleFailedFactoryStart(start, MIGRATION_FAILED)).resolves.toBeUndefined();

    expect(read(database())).toBe(MIGRATED);
    expect(read(`${database()}-wal`)).toBe('wal frames from the migration');
    expect(fs.readdirSync(home).sort()).toEqual([
      'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal', 'cowork.db.factory-backup', 'cowork.db.restored',
    ]);
    expect(factoryStartState()).toBeNull();
  });

  it('writes the marker through its own temp file, so a marker that never reached its name stops the restore', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    const rename = fs.promises.rename.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from) === `${marker()}.tmp`) throw Object.assign(new Error('rename failed'), { code: 'EIO' });
      return rename(from, to);
    });
    try {
      await settleFailedFactoryStart(start, MIGRATION_FAILED);
    } finally {
      spy.mockRestore();
    }

    expect(read(database())).toBe(MIGRATED);
    expect(fs.existsSync(marker())).toBe(false);
    expect(factoryStartState()).toBeNull();
  });

  it('puts the companion files back and removes its marker when the swap fails', async () => {
    const start = noteStart();
    /* A directory where the database should be makes the final rename fail
       after the copy, the marker and the moves aside have succeeded. */
    fs.mkdirSync(database());
    fs.writeFileSync(path.join(database(), 'keep'), 'untouched');
    fs.writeFileSync(`${database()}-journal`, 'hot journal from the migration');
    fs.writeFileSync(`${database()}-wal`, 'wal frames from the migration');
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await expect(settleFailedFactoryStart(start, MIGRATION_FAILED)).resolves.toBeUndefined();

    expect(read(`${database()}-journal`)).toBe('hot journal from the migration');
    expect(read(`${database()}-wal`)).toBe('wal frames from the migration');
    expect(read(path.join(database(), 'keep'))).toBe('untouched');
    expect(fs.readdirSync(home).sort()).toEqual([
      'cowork.db', 'cowork.db-journal', 'cowork.db-wal', 'cowork.db.factory-backup',
    ]);
    expect(factoryStartState()).toBeNull();
  });

  it("keeps an earlier restore's marker when the swap fails", async () => {
    const start = noteStart();
    fs.mkdirSync(database());
    fs.writeFileSync(marker(), restoreMarkerJson(new Date(Date.UTC(2026, 10, 30))));
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(fs.existsSync(marker())).toBe(true);
    expect(fs.existsSync(restoreTemp())).toBe(false);
    expect(factoryStartState()).toBeNull();
  });

  it('leaves the copy and the marker for the next start when a companion file cannot go back', async () => {
    const start = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);
    const realRename = fs.promises.rename;
    /* The swap's rename fails, and so does the WAL's way back. */
    const rename = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === database() || String(to) === `${database()}-wal`) {
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      }
      return realRename(from, to);
    });
    try {
      await settleFailedFactoryStart(start, MIGRATION_FAILED);
    } finally {
      rename.mockRestore();
    }

    expect(factoryStartState()).toBeNull();
    expect(read(database())).toBe(MIGRATED);
    expect(read(setAside('-wal'))).toBe('wal frames from the migration');
    expect(read(restoreTemp())).toBe(BACKUP);
    expect(fs.existsSync(marker())).toBe(true);

    /* The next start finishes the restore before its sidecar opens anything. */
    await prepareFactoryStart({ COWORK_HOME: home });

    expect(read(database())).toBe(BACKUP);
    expect(fs.readdirSync(home).sort()).toEqual(['cowork.db', 'cowork.db.factory-backup', 'cowork.db.restored']);
  });
});

describe('a restore an exit cut off', () => {
  /* What an exit leaves when it lands inside restoreBackup: the copy is whole
     and the marker written before anything moves. */
  function writeCutOffRestore(): void {
    writeDated(backup(), BACKUP, Date.now() - 1_000);
    fs.writeFileSync(restoreTemp(), BACKUP);
    fs.writeFileSync(marker(), restoreMarkerJson(new Date()));
  }

  /* Delete all finishes another store's restore while a server an earlier
     launch left unchecked may still hold that store's database. */
  it('finishes a begun swap only on proof that no server holds the database, and asks none for a swap that never began', async () => {
    writeCutOffRestore();
    fs.writeFileSync(database(), MIGRATED);
    fs.writeFileSync(setAside('-wal'), 'wal frames from the migration');
    const refuses = vi.fn(async () => false);

    await expect(finishInterruptedRestore(database(), refuses)).resolves.toBe(false);

    expect(refuses).toHaveBeenCalledOnce();
    expect(read(database())).toBe(MIGRATED);
    expect(read(restoreTemp())).toBe(BACKUP);
    expect(read(setAside('-wal'))).toBe('wal frames from the migration');

    const proves = vi.fn(async () => true);
    await expect(finishInterruptedRestore(database(), proves)).resolves.toBe(true);
    expect(proves).toHaveBeenCalledOnce();
    expect(read(database())).toBe(BACKUP);

    fs.writeFileSync(restoreTemp(), BACKUP);
    const unasked = vi.fn(async () => false);
    await expect(finishInterruptedRestore(database(), unasked)).resolves.toBe(true);
    expect(unasked).not.toHaveBeenCalled();
    expect(fs.existsSync(restoreTemp())).toBe(false);
  });

  it('finishes the swap when the exit came while the companion files moved aside', async () => {
    writeCutOffRestore();
    /* The journal and the WAL had moved aside; the shm had not. */
    fs.writeFileSync(database(), MIGRATED);
    fs.writeFileSync(setAside('-journal'), 'hot journal from the migration');
    fs.writeFileSync(setAside('-wal'), 'wal frames from the migration');
    fs.writeFileSync(`${database()}-shm`, 'shm index');

    const start = await prepareFactoryStart({ COWORK_HOME: home });

    expect(read(database())).toBe(BACKUP);
    expect(fs.readdirSync(home).sort()).toEqual(['cowork.db', 'cowork.db.factory-backup', 'cowork.db.restored']);
    expect(start.databasePath).toBe(database());
  });

  it('deletes the moved files when the exit came after the rename', async () => {
    writeCutOffRestore();
    fs.renameSync(restoreTemp(), database());
    fs.writeFileSync(setAside('-wal'), 'wal frames from the migration');
    fs.writeFileSync(setAside('-shm'), 'shm index');

    await prepareFactoryStart({ COWORK_HOME: home });

    expect(read(database())).toBe(BACKUP);
    expect(fs.readdirSync(home).sort()).toEqual(['cowork.db', 'cowork.db.factory-backup', 'cowork.db.restored']);
  });

  it('deletes a copy the exit cut off before anything moved, and leaves the database alone', async () => {
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, Date.now() - 1_000);
    fs.writeFileSync(restoreTemp(), 'database as it was bef');
    fs.writeFileSync(`${marker()}.tmp`, '{"restored_');

    await prepareFactoryStart({ COWORK_HOME: home });

    expect(read(database())).toBe(MIGRATED);
    expect(read(`${database()}-wal`)).toBe('wal frames from the migration');
    expect(fs.readdirSync(home).sort()).toEqual([
      'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal', 'cowork.db.factory-backup',
    ]);
  });

  it('reports a cut-off restore it cannot finish, and leaves the copy and the moved files for the next try', async () => {
    writeCutOffRestore();
    fs.writeFileSync(setAside('-wal'), 'wal frames from the migration');
    /* A directory where cowork.db goes makes the copy's rename fail. */
    fs.mkdirSync(database());
    fs.writeFileSync(path.join(database(), 'keep'), '');

    const start = await prepareFactoryStart({ COWORK_HOME: home });

    expect(start.unfinishedRestore).toBe(true);
    expect(read(restoreTemp())).toBe(BACKUP);
    expect(read(setAside('-wal'))).toBe('wal frames from the migration');
  });

  it('puts back a companion file it moved when the cut-off restore still cannot finish', async () => {
    writeCutOffRestore();
    fs.writeFileSync(setAside('-wal'), 'wal frames from the migration');
    /* The shm had not moved aside before the exit, so this try moves it. */
    fs.writeFileSync(`${database()}-shm`, 'shm index');
    fs.mkdirSync(database());
    fs.writeFileSync(path.join(database(), 'keep'), '');

    const start = await prepareFactoryStart({ COWORK_HOME: home });

    expect(start.unfinishedRestore).toBe(true);
    expect(read(`${database()}-shm`)).toBe('shm index');
    expect(fs.existsSync(setAside('-shm'))).toBe(false);
  });

  it('notes the start as noteFactoryStart does, and changes nothing, when no restore was cut off', async () => {
    writeMigratedDatabase();
    fs.writeFileSync(credentialMarker(), '');
    const before = Date.now();

    const start = await prepareFactoryStart({ COWORK_HOME: home });

    expect(start).toEqual({
      databasePath: database(), startedAtMs: expect.any(Number), pendingCredentialClear: true,
      pendingRecordsDelete: { kind: 'none' }, unfinishedRestore: false,
    });
    expect(start.startedAtMs).toBeGreaterThanOrEqual(before);
    expect(fs.readdirSync(home).sort()).toEqual([
      '.pending-credential-clear', 'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal',
    ]);
  });

  it('leaves a store it cannot name alone', async () => {
    const start = await prepareFactoryStart({ DATABASE_URI: 'postgresql://db.internal/cowork' });
    expect(start).toEqual({
      databasePath: null, startedAtMs: expect.any(Number), pendingCredentialClear: false,
      pendingRecordsDelete: { kind: 'none' }, unfinishedRestore: false,
    });
  });
});

describe('a database the spawn environment names through DATABASE_URI_FILE', () => {
  /* The database the URI file names, outside COWORK_HOME. */
  const opened = () => path.join(home, 'elsewhere', 'cowork.db');
  function uriFileEnv(): NodeJS.ProcessEnv {
    fs.mkdirSync(path.dirname(opened()));
    const uriFile = path.join(home, 'database-uri');
    fs.writeFileSync(uriFile, `sqlite:///${opened()}\n`);
    return { COWORK_HOME: home, DATABASE_URI_FILE: uriFile };
  }

  it('watches <COWORK_HOME>/cowork.db, so a failed start restores nothing', async () => {
    const start = noteFactoryStart(uriFileEnv(), Date.now() - 10_000);
    expect(start.databasePath).toBe(database());
    /* The sidecar backed up the database it opened and then migrated it. */
    fs.writeFileSync(opened(), MIGRATED);
    writeDated(`${opened()}.factory-backup`, BACKUP, start.startedAtMs + 1_000);
    fs.writeFileSync(database(), 'the COWORK_HOME store');

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(opened())).toBe(MIGRATED);
    expect(read(`${opened()}.factory-backup`)).toBe(BACKUP);
    expect(read(database())).toBe('the COWORK_HOME store');
    expect(fs.existsSync(marker())).toBe(false);
    expect(factoryStartState()).toBeNull();
  });

  it("deletes <COWORK_HOME>/cowork.db.factory-backup on a successful start, and keeps the opened database's backup", async () => {
    const start = noteFactoryStart(uriFileEnv());
    fs.writeFileSync(backup(), 'an earlier backup of the COWORK_HOME store');
    fs.writeFileSync(`${opened()}.factory-backup`, BACKUP);

    await settleStartedFactoryStart(start);

    expect(fs.existsSync(backup())).toBe(false);
    expect(read(`${opened()}.factory-backup`)).toBe(BACKUP);
  });
});

describe('a DATABASE_URI the guard reads as no path', () => {
  it.each([
    ['a relative path', () => 'sqlite:///cowork.db'],
    ['a query', () => `sqlite:///${database()}?mode=rwc`],
    ['percent-escapes', () => `sqlite:///${home}/cowork%2Edb`],
  ])('with %s, restores nothing after a failed start and deletes no backup after a successful one', async (_case, uri) => {
    const start = noteFactoryStart({ COWORK_HOME: home, DATABASE_URI: uri() }, Date.now() - 10_000);
    expect(start.databasePath).toBeNull();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, start.startedAtMs + 1_000);

    await settleFailedFactoryStart(start, MIGRATION_FAILED);

    expect(read(database())).toBe(MIGRATED);
    expect(factoryStartState()).toBeNull();

    await settleStartedFactoryStart(start);

    expect(read(backup())).toBe(BACKUP);
    expect(fs.readdirSync(home).sort()).toEqual([
      'cowork.db', 'cowork.db-journal', 'cowork.db-shm', 'cowork.db-wal', 'cowork.db.factory-backup',
    ]);
  });
});

describe('a start that fails before its spawn', () => {
  it('clears an earlier failure screen', async () => {
    await settleFailedFactoryStart(noteStart(), NEWER_DATA);
    const seen = vi.fn();
    onFactoryStartState(seen);

    clearFactoryStartState();

    expect(factoryStartState()).toBeNull();
    expect(seen).toHaveBeenCalledWith(null);
  });
});

describe('a successful start', () => {
  it('deletes the backup and clears the published failure', async () => {
    const failed = noteStart();
    writeMigratedDatabase();
    writeDated(backup(), BACKUP, failed.startedAtMs + 1_000);
    await settleFailedFactoryStart(failed, MIGRATION_FAILED);
    const seen = vi.fn();
    onFactoryStartState(seen);

    await settleStartedFactoryStart(noteFactoryStart({ COWORK_HOME: home }));

    expect(fs.existsSync(backup())).toBe(false);
    expect(read(database())).toBe(BACKUP);
    expect(factoryStartState()).toBeNull();
    expect(seen).toHaveBeenCalledWith(null);
  });

  it('is quiet when there is no backup', async () => {
    fs.writeFileSync(database(), MIGRATED);
    await expect(settleStartedFactoryStart(noteFactoryStart({ COWORK_HOME: home }))).resolves.toBeUndefined();
    expect(fs.readdirSync(home)).toEqual(['cowork.db']);
  });
});

describe('holdsNewerFactoryRefusal', () => {
  it('finds the refusal line wherever it sits in the tail', () => {
    expect(holdsNewerFactoryRefusal(NEWER_DATA.output)).toBe(true);
    expect(holdsNewerFactoryRefusal(`${NEWER_DATA.output}Traceback (most recent call last):\n`)).toBe(true);
  });

  it('ignores other refusals and a line that only quotes the text', () => {
    expect(holdsNewerFactoryRefusal(MIGRATION_FAILED.output)).toBe(false);
    expect(holdsNewerFactoryRefusal(`WARNING saw "${FACTORY_NEWER_REFUSAL}" in a log\n`)).toBe(false);
  });
});
