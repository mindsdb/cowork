// The one server process desktop main last spawned for this Cowork home, kept
// on disk so the next launch can stop it if the previous app process died
// without stopping it. The record is the only thing that lets main stop a
// server it did not spawn in this process: main never stops a process by the
// port it holds.

import * as fs from 'fs';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import { commandLineOf, isAlive, stopProcessTree } from './server-os';

const RECORD_FILE = '.server_process.json';

/** What main recorded about the server it spawned. */
export interface RecordedServer {
  readonly pid: number;
  /** The executable main spawned, and its arguments. */
  readonly command: string;
  readonly args: readonly string[];
  readonly port: number;
}

function recordPath(home: string): string {
  return path.join(home, RECORD_FILE);
}

function isRecordedServer(value: unknown): value is RecordedServer {
  const v = value as Partial<RecordedServer> | null;
  return !!v
    && Number.isInteger(v.pid) && (v.pid as number) > 0
    && typeof v.command === 'string' && v.command !== ''
    && Array.isArray(v.args) && v.args.every((a) => typeof a === 'string')
    && Number.isInteger(v.port);
}

/** Owner-only, as the rest of the Cowork home's state files. */
export function writeServerRecord(home: string, record: RecordedServer): void {
  try {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.writeFileSync(recordPath(home), `${JSON.stringify(record)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.chmodSync(recordPath(home), 0o600);
  } catch (err) {
    diagnostic('main.server-record', 'WARNING', 'server_record_write_failed', err);
  }
}

/**
 * The recorded server, or null when there is none. A record that can't be read
 * or parsed is reported and read as none: main then leaves whatever runs alone
 * and starts on a free port, so a bad record never stops a process.
 */
export function readServerRecord(home: string): RecordedServer | null {
  let text: string;
  try {
    text = fs.readFileSync(recordPath(home), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      diagnostic('main.server-record', 'WARNING', 'server_record_read_failed', err);
    }
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecordedServer(parsed)) return parsed;
  } catch { /* reported below */ }
  diagnostic('main.server-record', 'WARNING', 'server_record_invalid', '[server] the recorded server process is unreadable; leaving it');
  return null;
}

/** Forget the record, but only while it still names `pid`: a later spawn's
 *  record stays. */
export function clearServerRecord(home: string, pid: number): void {
  const record = readServerRecord(home);
  if (record && record.pid !== pid) return;
  try {
    fs.rmSync(recordPath(home), { force: true });
  } catch (err) {
    diagnostic('main.server-record', 'WARNING', 'server_record_clear_failed', err);
  }
}

/** Whether `commandLine` is the command main recorded: the spawned executable
 *  and each of its arguments appear in it. A process the OS gave the same id
 *  later runs something else. */
export function runsRecordedCommand(commandLine: string, record: RecordedServer): boolean {
  return commandLine.includes(record.command) && record.args.every((arg) => commandLine.includes(arg));
}

/**
 * Stop the server an earlier app process recorded, with its children, if that
 * process still runs the recorded command. Returns the pid that is still
 * running after the attempt, or null when nothing recorded is left.
 */
export async function stopRecordedServer(home: string): Promise<number | null> {
  const record = readServerRecord(home);
  if (!record) return null;
  if (!isAlive(record.pid)) {
    clearServerRecord(home, record.pid);
    return null;
  }
  const commandLine = await commandLineOf(record.pid);
  if (commandLine === null || !runsRecordedCommand(commandLine, record)) {
    // Another process has the id now, or its command can't be read: never stop it.
    diagnostic('main.server-record', 'INFO', 'server_record_names_another_process', `[server] pid ${record.pid} no longer runs the recorded server; leaving it`);
    clearServerRecord(home, record.pid);
    return null;
  }
  diagnostic('main.server-record', 'INFO', 'server_stopping_recorded_server', `[server] stopping the server an earlier launch left running (pid ${record.pid})`);
  if (await stopProcessTree(record.pid)) {
    clearServerRecord(home, record.pid);
    return null;
  }
  return record.pid;
}
