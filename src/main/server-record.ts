/* The one server process desktop main last spawned for this app instance, kept
   on disk so the next launch can stop it if the previous app process died
   without stopping it. The record is the only thing that lets main stop a
   server it did not spawn in this process: main never stops a process by the
   port it holds.

   The file is keyed on the app instance's userData folder, the folder
   Electron's single-instance lock is keyed on. A second instance that passes
   the lock with its own --user-data-dir reads its own record and never stops
   the first instance's server. */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { diagnostic } from '../shared/diagnostics';
import { isAlive, processIdentity, stopProcessTree } from './server-os';

/** What main recorded about the server it spawned. */
export interface RecordedServer {
  readonly pid: number;
  /** The executable main spawned, and its arguments. */
  readonly command: string;
  readonly args: readonly string[];
  readonly port: number;
  /** When the process started, as processStartedAt (server-os.ts) read it
   *  just after the spawn. Null when it could not be read then. */
  readonly startedAt: string | null;
}

/** The command a launch of this build spawns its server with. */
export interface ServerCommand {
  readonly command: string;
  readonly args: readonly string[];
}

/** The record file for the app instance whose userData folder is `userData`,
 *  in the Cowork home `home`. */
export function serverRecordFile(home: string, userData: string): string {
  const key = crypto.createHash('sha256').update(path.resolve(userData)).digest('hex').slice(0, 12);
  return path.join(home, `.server_process.${key}.json`);
}

function isRecordedServer(value: unknown): value is RecordedServer {
  const v = value as Partial<RecordedServer> | null;
  return !!v
    // pid 1 is init or launchd, never a server main spawned.
    && Number.isInteger(v.pid) && (v.pid as number) > 1
    && typeof v.command === 'string' && v.command !== ''
    && Array.isArray(v.args) && v.args.every((a) => typeof a === 'string')
    && Number.isInteger(v.port)
    && (v.startedAt === null || typeof v.startedAt === 'string');
}

/** Owner-only, as the rest of the Cowork home's state files. */
export function writeServerRecord(file: string, record: RecordedServer): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${JSON.stringify(record)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch (err) {
    diagnostic('main.server-record', 'WARNING', 'server_record_write_failed', err);
  }
}

/**
 * The recorded server, or null when there is none. A record that can't be read
 * or parsed is reported and read as none: main then leaves whatever runs alone
 * and starts on a free port, so a bad record never stops a process.
 */
export function readServerRecord(file: string): RecordedServer | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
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
export function clearServerRecord(file: string, pid: number): void {
  const record = readServerRecord(file);
  if (record && record.pid !== pid) return;
  try {
    fs.rmSync(file, { force: true });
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

function sameCommand(record: RecordedServer, expected: ServerCommand): boolean {
  return record.command === expected.command
    && record.args.length === expected.args.length
    && record.args.every((arg, i) => arg === expected.args[i]);
}

/**
 * Stop the server an earlier app process recorded, with its children, if that
 * process is still the one main spawned. Returns the pid that is still running
 * after the attempt, or null when nothing recorded is left.
 *
 * Main stops it only when all of these hold:
 * - the record names this build's server command (`expected`);
 * - the process still runs that command;
 * - it started when the record says, so the OS has not given its id to a later
 *   process that happens to run the same command.
 */
export async function stopRecordedServer(file: string, expected: ServerCommand | null): Promise<number | null> {
  const record = readServerRecord(file);
  if (!record) return null;
  if (!isAlive(record.pid)) {
    clearServerRecord(file, record.pid);
    return null;
  }
  const leave = (why: string): null => {
    diagnostic('main.server-record', 'INFO', 'server_record_names_another_process', `[server] pid ${record.pid} ${why}; leaving it`);
    clearServerRecord(file, record.pid);
    return null;
  };
  if (!expected || !sameCommand(record, expected)) return leave('was recorded with another server command than this build runs');
  const identity = await processIdentity(record.pid);
  if (identity === null || !runsRecordedCommand(identity.commandLine, record)) return leave('no longer runs the recorded server');
  if (record.startedAt !== null && identity.startedAt !== record.startedAt) return leave('started after the recorded server');
  diagnostic('main.server-record', 'INFO', 'server_stopping_recorded_server', `[server] stopping the server an earlier launch left running (pid ${record.pid})`);
  if (await stopProcessTree(record.pid)) {
    clearServerRecord(file, record.pid);
    return null;
  }
  return record.pid;
}
