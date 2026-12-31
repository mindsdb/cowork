/* The record of the server main spawned, on a real filesystem, and the stop
   of a recorded server against real processes. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { processStartedAt } from './server-os';
import {
  clearServerRecord,
  readServerRecord,
  runsRecordedCommand,
  serverRecordFile,
  stopRecordedServer,
  writeServerRecord,
  type RecordedServer,
} from './server-record';

const RECORD: RecordedServer = { pid: 4242, command: '/Users/me/.cowork/bin/cowork-server', args: [], port: 27903, startedAt: null };

let home: string;
let file: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-server-record-'));
  file = serverRecordFile(home, '/Users/me/Library/Application Support/MindsHub Cowork');
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe('the server record', () => {
  it('reads back what was written, owner-only', () => {
    writeServerRecord(file, { ...RECORD, startedAt: 'Mon Dec  1 09:00:00 2026' });

    expect(readServerRecord(file)).toEqual({ ...RECORD, startedAt: 'Mon Dec  1 09:00:00 2026' });
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('keeps one file per app instance, keyed on its userData folder', () => {
    // A second instance with its own --user-data-dir passes the
    // single-instance lock and must never read the first instance's record.
    const second = serverRecordFile(home, '/tmp/second-checkout-user-data');

    expect(second).not.toBe(file);
    expect(serverRecordFile(home, '/Users/me/Library/Application Support/MindsHub Cowork')).toBe(file);
    expect(path.dirname(file)).toBe(home);
    expect(path.basename(file)).toMatch(/^\.server_process\.[0-9a-f]{12}\.json$/);
  });

  it('reads as none when there is no record, or one that is not a record', () => {
    expect(readServerRecord(file)).toBeNull();
    fs.writeFileSync(file, '{"pid":"4242"}');
    expect(readServerRecord(file)).toBeNull();
    fs.writeFileSync(file, 'not json');
    expect(readServerRecord(file)).toBeNull();
  });

  it('reads a record that names pid 1 or below as none', () => {
    fs.writeFileSync(file, JSON.stringify({ ...RECORD, pid: 1 }));
    expect(readServerRecord(file)).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ ...RECORD, pid: 0 }));
    expect(readServerRecord(file)).toBeNull();
  });

  it("is cleared only by its own pid's exit, so a later spawn's record stays", () => {
    writeServerRecord(file, RECORD);

    clearServerRecord(file, 1111);
    expect(readServerRecord(file)).toEqual(RECORD);

    clearServerRecord(file, RECORD.pid);
    expect(readServerRecord(file)).toBeNull();
  });

  /* A link at the record's name, as another account could plant while an
   * older build left the home open, would have the write land in, and the
   * owner-only mode change, whatever file it leads to. */
  it.skipIf(process.platform === 'win32')('replaces a link at its name rather than writing through it, and changes no mode where the link leads', () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-server-record-elsewhere-'));
    try {
      const target = path.join(elsewhere, 'notes.txt');
      fs.writeFileSync(target, 'kept\n');
      fs.chmodSync(target, 0o644);
      fs.symlinkSync(target, file);

      writeServerRecord(file, RECORD);

      expect(fs.readFileSync(target, 'utf8')).toBe('kept\n');
      expect(fs.statSync(target).mode & 0o777).toBe(0o644);
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(false);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(readServerRecord(file)).toEqual(RECORD);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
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

  /** A detached process that runs `command` with no arguments. */
  function startDetachedCommand(command: string): number {
    const child = spawn(command, [], { detached: true, stdio: 'ignore' });
    child.unref();
    return child.pid as number;
  }

  /** This build's server command, as the test's processes run it. */
  const NODE = { command: process.execPath, args: ['-e'] };

  async function recordOf(pid: number): Promise<RecordedServer> {
    return { pid, ...NODE, port: 0, startedAt: await processStartedAt(pid) };
  }

  it('stops a recorded server that still runs its command, even while paused', async () => {
    const pid = startDetached('setInterval(() => {}, 1000)');
    process.kill(pid, 'SIGSTOP');
    writeServerRecord(file, await recordOf(pid));

    const survivor = await stopRecordedServer(file, NODE);

    expect(survivor).toBeNull();
    expect(alive(pid)).toBe(false);
    expect(readServerRecord(file)).toBeNull();
  });

  it('leaves a recorded pid alone when it runs another command', async () => {
    const pid = startDetached('setInterval(() => {}, 1000)');
    try {
      writeServerRecord(file, { pid, command: '/nowhere/cowork-server', args: [], port: 0, startedAt: null });

      expect(await stopRecordedServer(file, { command: '/nowhere/cowork-server', args: [] })).toBeNull();
      expect(alive(pid)).toBe(true);
      expect(readServerRecord(file)).toBeNull();
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });

  it('leaves a recorded pid alone when the OS gave its id to a later process with the same command', async () => {
    // The record's start time is the earlier server's; this process started later.
    const pid = startDetached('setInterval(() => {}, 1000)');
    try {
      writeServerRecord(file, { ...(await recordOf(pid)), startedAt: 'Thu Jan  1 00:00:00 1970' });

      expect(await stopRecordedServer(file, NODE)).toBeNull();
      expect(alive(pid)).toBe(true);
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });

  it("leaves a recorded pid alone when the record names another command than this build's", async () => {
    const pid = startDetached('setInterval(() => {}, 1000)');
    try {
      writeServerRecord(file, await recordOf(pid));

      expect(await stopRecordedServer(file, { command: '/Users/me/.local/bin/cowork-server', args: [] })).toBeNull();
      expect(await stopRecordedServer(file, null)).toBeNull();
      expect(alive(pid)).toBe(true);
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });

  it('stops a recorded server that a version-manager shim started and then exec-ed into', async () => {
    // The live command line names the real program, not the recorded shim;
    // the pid and its start time still name the process main spawned.
    const shim = path.join(home, 'uv-shim');
    fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" -e 'setInterval(() => {}, 1000)'\n`, { mode: 0o755 });
    const pid = startDetachedCommand(shim);
    await new Promise((r) => setTimeout(r, 300));
    writeServerRecord(file, { pid, command: shim, args: [], port: 0, startedAt: await processStartedAt(pid) });

    const survivor = await stopRecordedServer(file, { command: shim, args: [] });

    expect(survivor).toBeNull();
    expect(alive(pid)).toBe(false);
  });

  it('forgets a record whose process is gone', async () => {
    writeServerRecord(file, { ...RECORD, pid: 2 ** 22 + 12345 });

    expect(await stopRecordedServer(file, NODE)).toBeNull();
    expect(readServerRecord(file)).toBeNull();
  });
});
