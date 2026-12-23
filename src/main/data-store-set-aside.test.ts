import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/* The real file system, with two seams a test can set: `rename` stands in
   for one rename and gets the real one to call, and `beforeLstat` runs before
   each lstat. Unset, every call is the real one. */
type RealRename = (from: fs.PathLike, to: fs.PathLike) => void;
const fsSeams = vi.hoisted(() => ({
  rename: null as ((from: string, to: string, real: RealRename) => void) | null,
  beforeLstat: null as ((file: string) => void) | null,
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    renameSync: (from: fs.PathLike, to: fs.PathLike) => (fsSeams.rename
      ? fsSeams.rename(String(from), String(to), actual.renameSync)
      : actual.renameSync(from, to)),
    lstatSync: ((file: fs.PathLike, options?: fs.StatSyncOptions) => {
      fsSeams.beforeLstat?.(String(file));
      return actual.lstatSync(file, options);
    }) as typeof actual.lstatSync,
  };
});

/* The set-aside of a store's database, run against a real directory so the
   renames are the shipped ones. When main allows it is tested in
   server-process.test.ts. */
import { setAsideDataStore } from './data-store-set-aside';
import {
  MIGRATION_BACKUP_SUFFIX,
  MIGRATION_BACKUP_TEMP_SUFFIX,
  MIGRATION_RESTORE_INTENT_SUFFIX,
} from './migration-backup';

let dir: string;
let db: string;

const NOW = new Date('2026-12-17T10:15:09.482Z');
const STAMP = '.set-aside-20261217T101509Z';

/* Every file that belongs to a store's database, as its suffix. */
const COMPANIONS = [
  '-journal',
  '-wal',
  '-shm',
  MIGRATION_BACKUP_SUFFIX,
  MIGRATION_BACKUP_TEMP_SUFFIX,
  MIGRATION_RESTORE_INTENT_SUFFIX,
];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-set-aside-'));
  db = path.join(dir, 'cowork.db');
});

afterEach(() => {
  fsSeams.rename = null;
  fsSeams.beforeLstat = null;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/* The folder's files and what each holds, so a test can show that nothing
   was lost, overwritten or left behind. */
function folder(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    files[name] = fs.lstatSync(file).isSymbolicLink() ? `link:${fs.readlinkSync(file)}` : fs.readFileSync(file, 'utf8');
  }
  return files;
}

function plantStore(suffixes: readonly string[] = COMPANIONS): void {
  fs.writeFileSync(db, 'the database', { mode: 0o600 });
  for (const suffix of suffixes) fs.writeFileSync(db + suffix, `the ${suffix} file`, { mode: 0o600 });
}

describe('setAsideDataStore', () => {
  it('renames the database and every file beside it to one stamped base name, and deletes nothing', async () => {
    plantStore();
    fs.writeFileSync(path.join(dir, 'settings.json'), 'not part of the database');

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: true, setAside: `cowork.db${STAMP}` });

    expect(folder()).toEqual({
      [`cowork.db${STAMP}`]: 'the database',
      [`cowork.db${STAMP}-journal`]: 'the -journal file',
      [`cowork.db${STAMP}-shm`]: 'the -shm file',
      [`cowork.db${STAMP}-wal`]: 'the -wal file',
      [`cowork.db${STAMP}.pre-migration`]: 'the .pre-migration file',
      [`cowork.db${STAMP}.pre-migration.restoring`]: 'the .pre-migration.restoring file',
      [`cowork.db${STAMP}.pre-migration.tmp`]: 'the .pre-migration.tmp file',
      'settings.json': 'not part of the database',
    });
  });

  it('renames the database alone when it has no file beside it', async () => {
    plantStore([]);

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: true, setAside: `cowork.db${STAMP}` });

    expect(folder()).toEqual({ [`cowork.db${STAMP}`]: 'the database' });
  });

  it('stamps the name with the UTC time, to the second', async () => {
    plantStore([]);

    const result = await setAsideDataStore(db, new Date('2027-01-02T03:04:05.999+09:00'));

    expect(result).toEqual({ ok: true, setAside: 'cowork.db.set-aside-20270101T180405Z' });
  });

  it('renames nothing when the database is not there', async () => {
    fs.writeFileSync(db + '-wal', 'a log with no database');
    const before = folder();

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: false, reason: 'store-missing' });

    expect(folder()).toEqual(before);
  });

  it.each(['', ...COMPANIONS])('renames nothing when the set-aside name of "cowork.db%s" is taken', async (suffix) => {
    plantStore();
    fs.writeFileSync(db + STAMP + suffix, 'set aside a moment ago');
    const before = folder();

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: false, reason: 'target-exists' });

    expect(folder()).toEqual(before);
  });

  it('refuses a taken set-aside name even for a file the store does not have', async () => {
    // Left there, another database's log would be read as this one's.
    plantStore([]);
    fs.writeFileSync(`${db}${STAMP}-wal`, 'the log of another database');
    const before = folder();

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: false, reason: 'target-exists' });

    expect(folder()).toEqual(before);
  });

  it.skipIf(process.platform === 'win32').each(['', '-wal', MIGRATION_BACKUP_SUFFIX])(
    'renames nothing, and follows no link, when "cowork.db%s" is a symbolic link',
    async (suffix) => {
      plantStore();
      const elsewhere = path.join(dir, 'elsewhere');
      fs.writeFileSync(elsewhere, 'a file the link points at');
      fs.rmSync(db + suffix);
      fs.symlinkSync(elsewhere, db + suffix);
      const before = folder();

      await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: false, reason: 'not-regular-file' });

      expect(folder()).toEqual(before);
    },
  );

  it('renames nothing when a file beside the database is a folder', async () => {
    plantStore([]);
    fs.mkdirSync(db + '-journal');

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: false, reason: 'not-regular-file' });

    expect(fs.readFileSync(db, 'utf8')).toBe('the database');
    expect(fs.existsSync(db + STAMP)).toBe(false);
  });

  it.skipIf(typeof process.getuid !== 'function')('renames nothing when the files belong to another user', async () => {
    plantStore();
    const before = folder();
    vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({ ok: false, reason: 'not-owned' });

    expect(folder()).toEqual(before);
  });

  it('puts every file back under its name when a rename fails part-way', async () => {
    plantStore();
    const before = folder();
    fsSeams.rename = (from, to, real) => {
      if (from === db) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      real(from, to);
    };

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({
      ok: false,
      reason: 'rename-failed',
      detail: 'EIO: i/o error, rename',
    });

    expect(folder()).toEqual(before);
  });

  it('says so when a file that was renamed cannot be moved back', async () => {
    plantStore(['-wal']);
    fsSeams.rename = (from, to, real) => {
      if (from === db || from === `${db}${STAMP}-wal`) {
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      }
      real(from, to);
    };

    await expect(setAsideDataStore(db, NOW)).resolves.toMatchObject({ ok: false, reason: 'rename-incomplete' });

    fsSeams.rename = null;
    expect(folder()).toEqual({ 'cowork.db': 'the database', [`cowork.db${STAMP}-wal`]: 'the -wal file' });
  });

  it('reports a folder it cannot read without renaming anything', async () => {
    plantStore();
    const before = folder();
    fsSeams.beforeLstat = (file) => {
      if (file === db + '-shm') throw Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' });
    };

    await expect(setAsideDataStore(db, NOW)).resolves.toEqual({
      ok: false,
      reason: 'inspect-failed',
      detail: 'EIO: i/o error, lstat',
    });

    fsSeams.beforeLstat = null;
    expect(folder()).toEqual(before);
  });

  it('renames the database last, after the files SQLite would read beside a new one', async () => {
    plantStore();
    const order: string[] = [];
    fsSeams.rename = (from, to, real) => {
      order.push(path.basename(from));
      real(from, to);
    };

    await setAsideDataStore(db, NOW);

    expect(order.at(-1)).toBe('cowork.db');
    expect(order.indexOf('cowork.db.pre-migration.restoring')).toBeLessThan(order.indexOf('cowork.db.pre-migration'));
    expect(order).toHaveLength(COMPANIONS.length + 1);
  });
});
