import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* Delete all removes the served store's covered marker and the emptied list
   of unmarked stores a moment after a write. On Windows an antivirus scan of
   the fresh file can still hold it, and the removal fails with EPERM until
   the scan lets go. fs exports are non-configurable ESM bindings, so failing
   one removal needs a module mock and its own file. */
const control = vi.hoisted(() => ({ failing: '', failures: 0, attempts: 0 }));
vi.mock('fs', async (importActual) => {
  const actual = await importActual<typeof import('fs')>();
  return {
    ...actual,
    default: actual,
    rmSync: (file: fs.PathLike, options?: fs.RmOptions) => {
      if (control.failing !== '' && path.basename(String(file)) === control.failing) {
        control.attempts += 1;
        if (control.failures > 0) {
          control.failures -= 1;
          throw Object.assign(new Error('EPERM: operation not permitted, unlink'), { code: 'EPERM' });
        }
      }
      return actual.rmSync(file, options);
    },
  };
});

import { PENDING_RECORDS_DELETE_MARKER, pendingRecordsDeleteJson } from '../shared/factory-contract';
import { ORGS_DIR } from './account-data';
import { pendingRecordsDeleteStores, removeCoveredRecordsDeleteMarker, writeUnmarkedStores } from './pending-records-delete';

const UNMARKED_STORES_FILE = '.pending-records-delete-unmarked';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-records-delete-lock-'));
  control.failing = '';
  control.failures = 0;
  control.attempts = 0;
});

afterEach(() => {
  control.failing = '';
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Delete all’s removals under a transient lock', () => {
  it('retries the emptied list’s removal a transient lock refuses, so no store reads unmarked after a finished Delete all', async () => {
    const other = path.join(root, ORGS_DIR, 'org-b');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, 'cowork.db'), 'records');
    expect(await writeUnmarkedStores(root, [other])).toBe(true);
    control.failing = UNMARKED_STORES_FILE;
    control.failures = 1;

    expect(await writeUnmarkedStores(root, [])).toBe(true);

    expect(control.attempts).toBe(2);
    expect(fs.existsSync(path.join(root, UNMARKED_STORES_FILE))).toBe(false);
    expect(pendingRecordsDeleteStores(root)).toEqual([]);
  });

  it('retries the covered marker’s removal a transient lock refuses, so the next start deletes nothing made since', async () => {
    fs.writeFileSync(path.join(root, PENDING_RECORDS_DELETE_MARKER), pendingRecordsDeleteJson('user-1', new Date('2026-12-01T00:00:00.000Z'), true));
    control.failing = PENDING_RECORDS_DELETE_MARKER;
    control.failures = 2;

    expect(await removeCoveredRecordsDeleteMarker(root, 'user-1')).toBe(true);

    expect(control.attempts).toBe(3);
    expect(fs.existsSync(path.join(root, PENDING_RECORDS_DELETE_MARKER))).toBe(false);
  });
});
