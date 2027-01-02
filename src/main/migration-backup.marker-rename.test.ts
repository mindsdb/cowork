import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* writeDurableMarker renames its temp file over the marker. On Windows an
   antivirus scan of the fresh temp file holds it for a moment, and the rename
   fails with EPERM until the scan lets go. fs exports are non-configurable ESM
   bindings, so failing the rename needs a module mock and its own file. */
const control = vi.hoisted(() => ({ renameFailures: 0, failureCode: 'EPERM', renames: 0 }));
vi.mock('fs', async (importActual) => {
  const actual = await importActual<typeof import('fs')>();
  return {
    ...actual,
    default: actual,
    renameSync: (from: fs.PathLike, to: fs.PathLike) => {
      control.renames += 1;
      if (control.renameFailures > 0) {
        control.renameFailures -= 1;
        throw Object.assign(new Error(`${control.failureCode}: rename failed`), { code: control.failureCode });
      }
      return actual.renameSync(from, to);
    },
  };
});

import { markerTempPath, writeDurableMarker } from './migration-backup';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-marker-rename-'));
  control.renameFailures = 0;
  control.failureCode = 'EPERM';
  control.renames = 0;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('writeDurableMarker under a transient lock', () => {
  it('retries a rename a transient lock refuses, and lands the whole marker', async () => {
    const marker = path.join(dir, '.pending-records-delete');
    control.renameFailures = 2;

    await writeDurableMarker(marker, 'body');

    expect(control.renames).toBe(3);
    expect(fs.readFileSync(marker, 'utf-8')).toBe('body');
    expect(fs.existsSync(markerTempPath(marker))).toBe(false);
  });

  it('removes its temp file when the rename fails for good', async () => {
    const marker = path.join(dir, '.pending-records-delete');
    control.renameFailures = 1;
    control.failureCode = 'EIO';

    await expect(writeDurableMarker(marker, 'body')).rejects.toMatchObject({ code: 'EIO' });

    expect(control.renames).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
