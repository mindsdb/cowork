/* A recorded server whose process can't be checked: main leaves it running and
   checks it again at the next launch, whatever the spawn in between writes. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const osState = vi.hoisted(() => ({
  identity: null as { commandLine: string; startedAt: string | null } | null,
}));
vi.mock('./server-os', () => ({
  isAlive: vi.fn(() => true),
  processIdentity: vi.fn(async () => osState.identity),
  stopProcessTree: vi.fn(async () => true),
}));

import { stopProcessTree } from './server-os';
import { readServerRecord, serverRecordFile, stopRecordedServer, writeServerRecord } from './server-record';

const COMMAND = { command: '/Users/me/.local/bin/cowork-server', args: [] };
let home: string;
let file: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-server-record-unchecked-'));
  file = serverRecordFile(home, '/Users/me/Library/Application Support/MindsHub Cowork');
  osState.identity = null;
  vi.mocked(stopProcessTree).mockClear();
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('a recorded server that cannot be checked', () => {
  it('is left running, and is checked again after a later spawn wrote its own record', async () => {
    writeServerRecord(file, { pid: 777, ...COMMAND, port: 0, startedAt: 'Mon Dec  1 09:00:00 2026' });

    expect(await stopRecordedServer(file, COMMAND)).toBeNull();
    expect(stopProcessTree).not.toHaveBeenCalled();

    // The launch spawns its own server, whose record replaces the old one.
    writeServerRecord(file, { pid: 888, ...COMMAND, port: 0, startedAt: 'Mon Dec  1 10:00:00 2026' });
    osState.identity = { commandLine: '/usr/bin/python3 /Users/me/.local/bin/cowork-server', startedAt: 'Mon Dec  1 09:00:00 2026' };

    await stopRecordedServer(file, COMMAND);

    expect(stopProcessTree).toHaveBeenCalledWith(777);
    expect(readServerRecord(`${file}.unchecked`)).toBeNull();
  });

  it('is left running when only its start time cannot be read', async () => {
    writeServerRecord(file, { pid: 777, ...COMMAND, port: 0, startedAt: 'Mon Dec  1 09:00:00 2026' });
    osState.identity = { commandLine: '/usr/bin/python3 /Users/me/.local/bin/cowork-server', startedAt: null };

    expect(await stopRecordedServer(file, COMMAND)).toBeNull();

    expect(stopProcessTree).not.toHaveBeenCalled();
    expect(readServerRecord(`${file}.unchecked`)?.pid).toBe(777);
  });
});
