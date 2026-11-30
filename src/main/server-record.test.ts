// The record of the server main spawned, on a real filesystem, and the stop
// of a recorded server against real processes.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  clearServerRecord,
  readServerRecord,
  runsRecordedCommand,
  stopRecordedServer,
  writeServerRecord,
  type RecordedServer,
} from './server-record';

const RECORD: RecordedServer = { pid: 4242, command: '/Users/me/.cowork/bin/cowork-server', args: [], port: 27903 };

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-server-record-'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe('the server record', () => {
  it('reads back what was written, owner-only', () => {
    writeServerRecord(home, RECORD);

    expect(readServerRecord(home)).toEqual(RECORD);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(home, '.server_process.json')).mode & 0o777).toBe(0o600);
    }
  });

  it('reads as none when there is no record, or one that is not a record', () => {
    expect(readServerRecord(home)).toBeNull();
    fs.writeFileSync(path.join(home, '.server_process.json'), '{"pid":"4242"}');
    expect(readServerRecord(home)).toBeNull();
    fs.writeFileSync(path.join(home, '.server_process.json'), 'not json');
    expect(readServerRecord(home)).toBeNull();
  });

  it("is cleared only by its own pid's exit, so a later spawn's record stays", () => {
    writeServerRecord(home, RECORD);

    clearServerRecord(home, 1111);
    expect(readServerRecord(home)).toEqual(RECORD);

    clearServerRecord(home, RECORD.pid);
    expect(readServerRecord(home)).toBeNull();
  });
});

describe('runsRecordedCommand', () => {
  it('matches the spawned executable and its arguments, as the OS shows them', () => {
    // A script with a shebang shows its interpreter first.
    expect(runsRecordedCommand('/usr/bin/python3 /Users/me/.cowork/bin/cowork-server', RECORD)).toBe(true);
    expect(runsRecordedCommand('/opt/homebrew/bin/uv run cowork-server', { ...RECORD, command: '/opt/homebrew/bin/uv', args: ['run', 'cowork-server'] })).toBe(true);
  });

  it('does not match a process that runs something else under the same id', () => {
    expect(runsRecordedCommand('/Applications/Safari.app/Contents/MacOS/Safari', RECORD)).toBe(false);
    expect(runsRecordedCommand('/opt/homebrew/bin/uv run other-tool', { ...RECORD, command: '/opt/homebrew/bin/uv', args: ['run', 'cowork-server'] })).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('stopRecordedServer against real processes', () => {
  /** A detached process that runs `script`, as main spawns the server. */
  function startDetached(script: string): number {
    const child = spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore' });
    child.unref();
    return child.pid as number;
  }

  it('stops a recorded server that still runs its command, even while paused', async () => {
    const pid = startDetached('setInterval(() => {}, 1000)');
    process.kill(pid, 'SIGSTOP');
    writeServerRecord(home, { pid, command: process.execPath, args: ['-e'], port: 0 });

    const survivor = await stopRecordedServer(home);

    expect(survivor).toBeNull();
    expect(alive(pid)).toBe(false);
    expect(readServerRecord(home)).toBeNull();
  });

  it('leaves a recorded pid alone when it runs another command', async () => {
    const pid = startDetached('setInterval(() => {}, 1000)');
    try {
      writeServerRecord(home, { pid, command: '/nowhere/cowork-server', args: [], port: 0 });

      expect(await stopRecordedServer(home)).toBeNull();
      expect(alive(pid)).toBe(true);
      expect(readServerRecord(home)).toBeNull();
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });

  it('forgets a record whose process is gone', async () => {
    writeServerRecord(home, { ...RECORD, pid: 2 ** 22 + 12345 });

    expect(await stopRecordedServer(home)).toBeNull();
    expect(readServerRecord(home)).toBeNull();
  });
});
