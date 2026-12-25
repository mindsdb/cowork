/* The dotenv queue, on a real filesystem. A rename that yields to a Windows
 * lock hands the event loop to the next caller, which must still wait for the
 * first caller's write when it names the same file another way. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* Real fs, with one switch: the next rename fails once with EBUSY, as a
 * reader holding the file open fails it on Windows. */
const control = vi.hoisted(() => ({ renameFailures: 0 }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const renameSync = ((...args: Parameters<typeof actual.renameSync>) => {
    if (control.renameFailures > 0) {
      control.renameFailures -= 1;
      throw Object.assign(new Error('EBUSY: forced by test, rename'), { code: 'EBUSY' });
    }
    return actual.renameSync(...args);
  }) as typeof actual.renameSync;
  const mocked = { ...actual, renameSync };
  return { ...mocked, default: mocked };
});

import { updateEnvFile } from './dotenv-update';

let root: string;

beforeEach(() => {
  control.renameFailures = 0;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-dotenv-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const append = (line: string) => (existing: string | null) => `${existing ?? ''}${line}\n`;

describe('updateEnvFile', () => {
  it('queues two updates of one file reached through a linked folder and its real one', async () => {
    const real = path.join(root, 'home');
    fs.mkdirSync(real);
    const linked = path.join(root, 'linked-home');
    fs.symlinkSync(real, linked);
    fs.writeFileSync(path.join(real, '.env'), 'A=1\n');
    control.renameFailures = 1;

    await Promise.all([
      updateEnvFile(path.join(linked, '.env'), append('B=2')),
      updateEnvFile(path.join(real, '.env'), append('C=3')),
    ]);

    expect(fs.readFileSync(path.join(real, '.env'), 'utf8')).toBe('A=1\nB=2\nC=3\n');
  });

  it('writes a file whose folder is the one named, when nothing links it', async () => {
    const envPath = path.join(root, '.env');

    await updateEnvFile(envPath, append('A=1'));
    await updateEnvFile(envPath, append('B=2'));

    expect(fs.readFileSync(envPath, 'utf8')).toBe('A=1\nB=2\n');
  });
});
