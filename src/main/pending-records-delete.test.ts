import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* Which stores Delete all marks, what marking writes, finishes and discards,
   and what Settings reads back, run against a real directory tree. */
import { PENDING_RECORDS_DELETE_MARKER, PROCESS_QUARANTINE_BUCKET_ENV, QUARANTINE_PREFIX, pendingRecordsDeleteJson } from '../shared/factory-contract';
import { ORGS_DIR, claimOrgRoot, orgStoreRoot } from './account-data';
import { finishInterruptedRestore as finishFactoryRestore } from './factory/restore-guard';
import { migrationSpawnOf, migrationTargetFromEnv, restoreMigrationBackup } from './migration-backup';
import { credentialClearState } from './pending-credential-clear';
import {
  markStoresForRecordsDelete,
  pendingRecordsDeleteStores,
  processQuarantineBucketEnv,
  recordsDeleteState,
  removeCoveredRecordsDeleteMarker,
  storeServedAgain,
  storesToMarkForRecordsDelete,
  writeUnmarkedStores,
} from './pending-records-delete';

const REQUESTED_AT = new Date('2026-12-06T12:00:00.000Z');
const BACKUPS = ['cowork.db.factory-backup', 'cowork.db.factory-backup.tmp', 'cowork.db.pre-migration', 'cowork.db.pre-migration.tmp'];

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-records-delete-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/* Marks the stores as Delete all does, with the factory restore's real
   finisher and a proof that no server but the running sidecar is left
   (noOtherServerLeft in server-process.ts), unless a test passes its answer.
   Every store may be served again unless a test says otherwise. */
const mark = (stores: readonly string[], noOtherServerLeft = true, servedAgain: (store: string) => boolean = () => true) =>
  markStoresForRecordsDelete(stores, { userId: 'user-1', requestedAt: REQUESTED_AT, servedAgain }, finishFactoryRestore, async () => noOtherServerLeft);

/* A store under the account root, with a database and the given files beside it. */
function store(segments: string[], files: readonly string[] = []): string {
  const dir = path.join(root, ...segments);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cowork.db'), 'records');
  for (const file of files) fs.writeFileSync(path.join(dir, file), 'copy');
  return dir;
}

const orgStore = (orgId: string, files: readonly string[] = []) => store([ORGS_DIR, orgId], files);
const marker = (dir: string) => path.join(dir, PENDING_RECORDS_DELETE_MARKER);
const database = (dir: string) => path.join(dir, 'cowork.db');
const read = (file: string) => fs.readFileSync(file, 'utf-8');
const files = (dir: string) => fs.readdirSync(dir).sort();

/* What a failed start of the store at `dir` leaves while its server may still
   hold the database: the app's copy of the database from before the migration,
   the migrated database with its WAL, and the restore intent, which
   restoreMigrationBackup writes when it can only owe the restore. */
async function oweMigrationRestore(dir: string): Promise<void> {
  const spawn = migrationSpawnOf(migrationTargetFromEnv({ COWORK_HOME: dir }, credentialClearState, recordsDeleteState)!)!;
  fs.writeFileSync(database(dir) + '.pre-migration.tmp', 'records before the migration');
  fs.renameSync(database(dir) + '.pre-migration.tmp', database(dir) + '.pre-migration');
  fs.writeFileSync(database(dir), 'migrated records');
  fs.writeFileSync(database(dir) + '-wal', 'wal of the migrated records');
  await expect(restoreMigrationBackup(spawn, 'start-failed', false, credentialClearState))
    .resolves.toEqual({ status: 'failed', reason: 'server-not-stopped' });
}

describe('storesToMarkForRecordsDelete', () => {
  it('takes every store of the account that holds a database, except the one that deleted', () => {
    const active = store([]);
    const other = orgStore('org-b');
    const quarantined = orgStore('_unresolved-q');
    fs.mkdirSync(path.join(root, ORGS_DIR, 'org-empty'), { recursive: true });

    const stores = storesToMarkForRecordsDelete(root, active + path.sep);

    expect(stores.sort()).toEqual([other, quarantined].sort());
  });

  it('takes the account root when an organization store deleted', () => {
    const accountRoot = store([]);
    const active = orgStore('org-b');
    expect(storesToMarkForRecordsDelete(root, active)).toEqual([accountRoot]);
  });
});

describe('markStoresForRecordsDelete', () => {
  it('marks the other store and discards its backups, and leaves the store that deleted untouched', async () => {
    const active = store([], BACKUPS);
    const other = orgStore('org-b', BACKUPS);

    const result = await mark(storesToMarkForRecordsDelete(root, active));

    expect(result).toEqual({ unmarked: [], backupsKept: [] });
    expect(fs.readFileSync(marker(other), 'utf-8')).toBe(pendingRecordsDeleteJson('user-1', REQUESTED_AT, true));
    expect(JSON.parse(fs.readFileSync(marker(other), 'utf-8'))).toEqual({ user_id: 'user-1', requested_at: '2026-12-06T12:00:00.000Z', served_again: true });
    expect(fs.statSync(marker(other)).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(other).sort()).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db'].sort());
    expect(fs.readFileSync(path.join(other, 'cowork.db'), 'utf-8')).toBe('records');

    expect(fs.existsSync(marker(active))).toBe(false);
    for (const file of BACKUPS) expect(fs.existsSync(path.join(active, file))).toBe(true);
  });

  it('replaces a marker an earlier Delete all left', async () => {
    const other = orgStore('org-b');
    fs.writeFileSync(marker(other), pendingRecordsDeleteJson('user-1', new Date('2026-12-01T00:00:00.000Z'), true));

    await mark([other]);

    expect(fs.readFileSync(marker(other), 'utf-8')).toBe(pendingRecordsDeleteJson('user-1', REQUESTED_AT, true));
  });

  it('names a store whose backup it can’t discard', async () => {
    const other = orgStore('org-b', ['cowork.db.pre-migration']);
    fs.mkdirSync(path.join(other, 'cowork.db.factory-backup', 'in-the-way'), { recursive: true });

    const result = await mark([other]);

    expect(result).toEqual({ unmarked: [], backupsKept: [other] });
    expect(fs.existsSync(marker(other))).toBe(true);
    expect(fs.existsSync(path.join(other, 'cowork.db.pre-migration'))).toBe(false);
  });

  it('writes served_again false in the marker of a store no process serves again', async () => {
    const left = orgStore('org-left');
    const member = orgStore('org-b');

    await mark([left, member], true, (dir) => dir !== left);

    expect(JSON.parse(read(marker(left)))).toMatchObject({ user_id: 'user-1', served_again: false });
    expect(JSON.parse(read(marker(member)))).toMatchObject({ user_id: 'user-1', served_again: true });
  });

  it.skipIf(process.platform === 'win32')('names a store whose marker write fails, and leaves no file of it behind', async () => {
    const blocked = orgStore('org-b');
    fs.chmodSync(blocked, 0o555);
    try {
      expect(await mark([blocked])).toEqual({ unmarked: [blocked], backupsKept: [] });
    } finally {
      fs.chmodSync(blocked, 0o755);
    }
    expect(files(blocked)).toEqual(['cowork.db']);
  });

  it('names a store whose marker it can’t write, and still marks the rest', async () => {
    const blocked = orgStore('org-b', ['cowork.db.factory-backup']);
    fs.mkdirSync(path.join(marker(blocked), 'in-the-way'), { recursive: true });
    const other = orgStore('org-c');

    const result = await mark([blocked, other]);

    expect(result).toEqual({ unmarked: [blocked], backupsKept: [] });
    expect(fs.existsSync(path.join(blocked, 'cowork.db.factory-backup'))).toBe(false);
    expect(fs.readdirSync(blocked).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(fs.readFileSync(marker(other), 'utf-8')).toBe(pendingRecordsDeleteJson('user-1', REQUESTED_AT, true));
  });
});

describe('markStoresForRecordsDelete and the restores desktop main owes another store', () => {
  it('removes a factory restore copy whose swap never began, and leaves the database alone', async () => {
    const other = orgStore('org-b', ['cowork.db.factory-restore.tmp']);

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [] });

    expect(files(other)).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db'].sort());
    expect(read(database(other))).toBe('records');
  });

  it('finishes a factory swap that began: the copy takes the database’s place, and the set-aside files go', async () => {
    const other = orgStore('org-b', ['cowork.db.factory-restore.tmp', 'cowork.db-wal.factory-restore-old', 'cowork.db.restored']);
    fs.writeFileSync(database(other) + '-shm', 'shm of the migrated records');

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [] });

    expect(read(database(other))).toBe('copy');
    expect(files(other)).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db', 'cowork.db.restored'].sort());
  });

  it('deletes the set-aside files a swap left once its copy was in place', async () => {
    const other = orgStore('org-b', ['cowork.db-wal.factory-restore-old', 'cowork.db-journal.factory-restore-old']);

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [] });

    expect(read(database(other))).toBe('records');
    expect(files(other)).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db'].sort());
  });

  it('finishes the app’s owed migration restore: the copy takes the database’s place, and the intent and the WAL go', async () => {
    const other = orgStore('org-b');
    await oweMigrationRestore(other);

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [] });

    expect(read(database(other))).toBe('records before the migration');
    expect(files(other)).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db'].sort());
  });

  it('keeps and names a store whose migration restore a server left unchecked could still hold, with its copy and its intent', async () => {
    const other = orgStore('org-b');
    await oweMigrationRestore(other);

    expect(await mark([other], false)).toEqual({ unmarked: [], backupsKept: [other] });

    expect(fs.existsSync(marker(other))).toBe(true);
    expect(read(database(other))).toBe('migrated records');
    expect(read(database(other) + '.pre-migration')).toBe('records before the migration');
    expect(fs.existsSync(database(other) + '.pre-migration.restoring')).toBe(true);
  });

  /* The copy is gone, and the database isn't the copy, so the intent can't
     be dropped or finished and stays for the store's next spawn. No copy of
     the records is left beside the store, though. */
  it('doesn’t count a store whose migration intent lost its copy as keeping one', async () => {
    const other = orgStore('org-b');
    await oweMigrationRestore(other);
    fs.rmSync(database(other) + '.pre-migration');

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [] });

    expect(read(database(other))).toBe('migrated records');
    expect(fs.existsSync(database(other) + '.pre-migration.restoring')).toBe(true);
    expect(fs.existsSync(marker(other))).toBe(true);
  });

  it('counts a store whose migration intent lost its copy as keeping one while a factory restore copy is left', async () => {
    const other = orgStore('org-b', ['cowork.db.factory-restore.tmp']);
    await oweMigrationRestore(other);
    fs.rmSync(database(other) + '.pre-migration');

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [other] });

    expect(read(database(other) + '.factory-restore.tmp')).toBe('copy');
  });

  it('keeps a factory swap that began while a server left unchecked could still hold the database', async () => {
    const other = orgStore('org-b', ['cowork.db.factory-restore.tmp', 'cowork.db-wal.factory-restore-old']);

    expect(await mark([other], false)).toEqual({ unmarked: [], backupsKept: [other] });

    expect(fs.existsSync(marker(other))).toBe(true);
    expect(read(database(other))).toBe('records');
    expect(read(database(other) + '.factory-restore.tmp')).toBe('copy');
    expect(read(database(other) + '-wal.factory-restore-old')).toBe('copy');
  });

  it('drops a migration intent whose copy already took the database’s place', async () => {
    const other = orgStore('org-b');
    await oweMigrationRestore(other);
    fs.rmSync(database(other) + '-wal');
    fs.renameSync(database(other) + '.pre-migration', database(other));

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [] });

    expect(read(database(other))).toBe('records before the migration');
    expect(files(other)).toEqual([PENDING_RECORDS_DELETE_MARKER, 'cowork.db'].sort());
  });

  it('writes the marker before a restore puts the copy’s records back', async () => {
    const other = orgStore('org-b', ['cowork.db.factory-restore.tmp', 'cowork.db-wal.factory-restore-old']);
    const markedAtSwap: boolean[] = [];
    const realRename = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === database(other)) markedAtSwap.push(fs.existsSync(marker(other)));
      return realRename(from, to);
    });

    await mark([other]);

    expect(markedAtSwap).toEqual([true]);
    expect(read(database(other))).toBe('copy');
  });

  it('leaves the owed restore of a store it can’t mark for that store’s own next spawn', async () => {
    const blocked = orgStore('org-b');
    await oweMigrationRestore(blocked);
    fs.mkdirSync(path.join(marker(blocked), 'in-the-way'), { recursive: true });

    expect(await mark([blocked])).toEqual({ unmarked: [blocked], backupsKept: [] });

    expect(read(database(blocked))).toBe('migrated records');
    expect(read(database(blocked) + '.pre-migration')).toBe('records before the migration');
    expect(fs.existsSync(database(blocked) + '.pre-migration.restoring')).toBe(true);
  });

  it('keeps and names a store whose migration restore it can’t finish, with the copy', async () => {
    /* The intent holds no identity, so nothing may be put back. */
    const other = orgStore('org-b', ['cowork.db.factory-backup', 'cowork.db.pre-migration', 'cowork.db.pre-migration.restoring']);

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [other] });

    expect(fs.existsSync(marker(other))).toBe(true);
    expect(read(database(other))).toBe('records');
    expect(fs.existsSync(path.join(other, 'cowork.db.factory-backup'))).toBe(false);
    expect(fs.existsSync(path.join(other, 'cowork.db.pre-migration'))).toBe(true);
    expect(fs.existsSync(path.join(other, 'cowork.db.pre-migration.restoring'))).toBe(true);
  });

  it('keeps and names a store whose factory swap it can’t finish, with the copy and the set-aside file', async () => {
    const other = orgStore('org-b', ['cowork.db.factory-restore.tmp', 'cowork.db-wal.factory-restore-old']);
    /* A folder where cowork.db goes makes the copy's rename fail. */
    fs.rmSync(database(other));
    fs.mkdirSync(path.join(database(other), 'in-the-way'), { recursive: true });

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [other] });

    expect(fs.existsSync(marker(other))).toBe(true);
    expect(read(database(other) + '.factory-restore.tmp')).toBe('copy');
    expect(read(database(other) + '-wal.factory-restore-old')).toBe('copy');
  });

  it('keeps and names a store whose factory restore copy the finished restore couldn’t remove', async () => {
    const other = orgStore('org-b');
    /* The factory restore's cleanup unlinks, which fails on a folder and is only logged. */
    fs.mkdirSync(path.join(database(other) + '.factory-restore.tmp', 'in-the-way'), { recursive: true });

    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [other] });

    expect(fs.existsSync(marker(other))).toBe(true);
    expect(fs.existsSync(database(other) + '.factory-restore.tmp')).toBe(true);
  });

  it('keeps and names a store whose set-aside file the finished factory restore couldn’t remove', async () => {
    const other = orgStore('org-b');
    /* The factory restore's cleanup unlinks, which fails on a folder and is only logged. */
    fs.mkdirSync(path.join(database(other) + '-wal.factory-restore-old', 'in-the-way'), { recursive: true });

    await expect(finishFactoryRestore(database(other), null)).resolves.toBe(true);
    expect(await mark([other])).toEqual({ unmarked: [], backupsKept: [other] });

    expect(fs.existsSync(marker(other))).toBe(true);
    expect(read(database(other))).toBe('records');
    expect(fs.existsSync(database(other) + '-wal.factory-restore-old')).toBe(true);
  });
});

describe('removeCoveredRecordsDeleteMarker', () => {
  it('removes a marker that names the user whose records the served delete removed', async () => {
    const active = store([]);
    fs.writeFileSync(marker(active), pendingRecordsDeleteJson('user-1', REQUESTED_AT, true));

    await expect(removeCoveredRecordsDeleteMarker(active, 'user-1')).resolves.toBe(true);

    expect(fs.readdirSync(active)).toEqual(['cowork.db']);
  });

  it('keeps a marker for another user, one that names no user, and one it can’t read', async () => {
    const active = store([]);
    for (const body of [pendingRecordsDeleteJson('user-2', REQUESTED_AT, true), '', 'null', '[]', '{"user_id":7}']) {
      fs.writeFileSync(marker(active), body);
      await expect(removeCoveredRecordsDeleteMarker(active, 'user-1')).resolves.toBe(true);
      expect(fs.readFileSync(marker(active), 'utf-8')).toBe(body);
    }
    fs.rmSync(marker(active));
    fs.mkdirSync(marker(active));
    await expect(removeCoveredRecordsDeleteMarker(active, 'user-1')).resolves.toBe(true);
    expect(fs.statSync(marker(active)).isDirectory()).toBe(true);
  });

  it('has nothing to do for a store with no marker', async () => {
    await expect(removeCoveredRecordsDeleteMarker(store([]), 'user-1')).resolves.toBe(true);
  });

  /* POSIX reads the refused removal as EACCES, which the removal retries as
     it would a transient Windows lock, so fake timers run out its waits. */
  it.skipIf(process.platform === 'win32')('says so when the covered marker can’t be removed', async () => {
    const active = store([]);
    fs.writeFileSync(marker(active), pendingRecordsDeleteJson('user-1', REQUESTED_AT, true));
    fs.chmodSync(active, 0o555);
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let removed: boolean | undefined;
      void removeCoveredRecordsDeleteMarker(active, 'user-1').then((answer) => { removed = answer; });
      while (removed === undefined) await vi.advanceTimersByTimeAsync(1_000);
      expect(removed).toBe(false);
    } finally {
      vi.useRealTimers();
      fs.chmodSync(active, 0o755);
    }
    expect(fs.existsSync(marker(active))).toBe(true);
  });
});

describe('recordsDeleteState', () => {
  it('reads none for a missing marker or store, and the body of a marker', () => {
    const dir = orgStore('org-b');
    expect(recordsDeleteState(dir)).toEqual({ kind: 'none' });
    expect(recordsDeleteState(path.join(root, 'missing'))).toEqual({ kind: 'none' });
    fs.writeFileSync(marker(dir), '{"user_id":"user-1"}');
    expect(recordsDeleteState(dir)).toEqual({ kind: 'pending', markerPath: marker(dir), body: '{"user_id":"user-1"}' });
  });

  it('reads a marker that is not a small regular file as unreadable, never as none', () => {
    const folder = orgStore('org-b');
    fs.mkdirSync(marker(folder));
    expect(recordsDeleteState(folder)).toEqual({ kind: 'unreadable', markerPath: marker(folder) });

    const large = orgStore('org-c');
    fs.writeFileSync(marker(large), 'x'.repeat(4097));
    expect(recordsDeleteState(large)).toEqual({ kind: 'unreadable', markerPath: marker(large) });

    const linked = orgStore('org-d');
    fs.writeFileSync(path.join(root, 'elsewhere'), '{}');
    fs.symlinkSync(path.join(root, 'elsewhere'), marker(linked));
    expect(recordsDeleteState(linked)).toEqual({ kind: 'unreadable', markerPath: marker(linked) });
  });
});

describe('pendingRecordsDeleteStores', () => {
  it('names each marked store by its organization: the root by its claim, the others by their folder', () => {
    const accountRoot = store([]);
    expect(claimOrgRoot(accountRoot, 'org-a').kind).toBe('claimed');
    fs.writeFileSync(marker(accountRoot), '{}');
    fs.writeFileSync(marker(orgStore('org-b')), '{}');
    orgStore('org-c');

    expect(pendingRecordsDeleteStores(root)).toEqual([{ orgId: 'org-a', state: 'marked' }, { orgId: 'org-b', state: 'marked' }]);
  });

  it('reads a root with no claim and a quarantine bucket as no organization', () => {
    fs.writeFileSync(marker(store([])), '{}');
    fs.writeFileSync(marker(orgStore('_unresolved-q')), '{}');

    expect(pendingRecordsDeleteStores(root)).toEqual([{ orgId: null, state: 'marked' }, { orgId: null, state: 'marked' }]);
  });

  it('counts a marker it can’t read as still pending', () => {
    fs.mkdirSync(marker(orgStore('org-b')));
    expect(pendingRecordsDeleteStores(root)).toEqual([{ orgId: 'org-b', state: 'marked' }]);
  });

  it('reads a marker that says no process serves its store again as such', () => {
    fs.writeFileSync(marker(orgStore('org-left')), pendingRecordsDeleteJson('user-1', REQUESTED_AT, false));
    expect(pendingRecordsDeleteStores(root)).toEqual([{ orgId: 'org-left', state: 'not-served-again' }]);
  });

  it('lists nothing when no store holds a marker', () => {
    store([]);
    orgStore('org-b');
    expect(pendingRecordsDeleteStores(root)).toEqual([]);
  });

  it('lists each store with a database that the unmarked list names and no marker covers', async () => {
    const accountRoot = store([]);
    const unmarked = orgStore('org-b');
    const marked = orgStore('org-c');
    const gone = path.join(root, ORGS_DIR, 'org-gone');
    fs.writeFileSync(marker(marked), pendingRecordsDeleteJson('user-1', REQUESTED_AT, true));

    await expect(writeUnmarkedStores(root, [accountRoot, unmarked, marked, gone])).resolves.toBe(true);

    expect(read(path.join(root, '.pending-records-delete-unmarked'))).toBe(`.\n${path.join(ORGS_DIR, 'org-b')}\n${path.join(ORGS_DIR, 'org-c')}\n${path.join(ORGS_DIR, 'org-gone')}\n`);
    expect(pendingRecordsDeleteStores(root)).toEqual([
      { orgId: null, state: 'unmarked' }, { orgId: 'org-b', state: 'unmarked' }, { orgId: 'org-c', state: 'marked' },
    ]);
  });

  it('removes the unmarked list once no store is owed a marker', async () => {
    const unmarked = orgStore('org-b');
    await writeUnmarkedStores(root, [unmarked]);

    await expect(writeUnmarkedStores(root, [])).resolves.toBe(true);

    expect(fs.existsSync(path.join(root, '.pending-records-delete-unmarked'))).toBe(false);
    expect(pendingRecordsDeleteStores(root)).toEqual([]);
  });

  it('throws when the unmarked list is there but can’t be read', () => {
    orgStore('org-b');
    fs.mkdirSync(path.join(root, '.pending-records-delete-unmarked'));
    expect(() => pendingRecordsDeleteStores(root)).toThrow();
  });
});

describe('storeServedAgain', () => {
  it('is false only for an organization’s store whose organization a full read doesn’t hold', () => {
    const members = new Set(['org-b']);
    expect(storeServedAgain(root, orgStore('org-left'), members)).toBe(false);
    expect(storeServedAgain(root, orgStore('org-b'), members)).toBe(true);
    expect(storeServedAgain(root, orgStore('org-left'), null)).toBe(true);
    expect(storeServedAgain(root, orgStore('org-left'), new Set())).toBe(true);
    expect(storeServedAgain(root, orgStore('_unresolved-q'), members)).toBe(true);
    expect(storeServedAgain(root, store([]), members)).toBe(true);
    expect(storeServedAgain(root, store(['elsewhere', 'org-left']), members)).toBe(true);
  });
});

describe('processQuarantineBucketEnv', () => {
  it('names this process’s quarantine bucket, the folder of an organization it can’t name, whether or not the bucket exists', () => {
    const env = processQuarantineBucketEnv(root);
    const bucket = env[PROCESS_QUARANTINE_BUCKET_ENV];

    expect(Object.keys(env)).toEqual([PROCESS_QUARANTINE_BUCKET_ENV]);
    expect(bucket).toMatch(new RegExp(`^${QUARANTINE_PREFIX}[0-9a-f]{8}$`));
    expect(bucket).toBe(path.basename(orgStoreRoot(root, '..')));
    expect(fs.existsSync(path.join(root, ORGS_DIR, bucket))).toBe(false);
    expect(processQuarantineBucketEnv(path.join(root, 'another-home'))).toEqual(env);
  });
});
