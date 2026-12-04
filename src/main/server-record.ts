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
import { readOwnTextFileSync, throwIfFileRefused, writePrivateFileSync } from './private-files';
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

/** Owner-only, as the rest of the Cowork home's state files: a new 0600 file
 *  renamed over the name (`writePrivateFileSync`), so a link or a file another
 *  account planted at that name, while an older build left the home open, is
 *  replaced rather than written through, and no mode changes outside the
 *  home. Nothing is looked up or written where the file is refused
 *  (`throwIfFileRefused`), as at or below another account's FUSE mount. */
export function writeServerRecord(file: string, record: RecordedServer): void {
  try {
    // Before the home is made, which would look it up in a refused one, as another account's FUSE mount.
    throwIfFileRefused(file);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writePrivateFileSync(file, `${JSON.stringify(record)}\n`);
  } catch (err) {
    diagnostic('main.server-record', 'WARNING', 'server_record_write_failed', err);
  }
}

/**
 * The recorded server, or null when there is none. A record that can't be read
 * or parsed is reported and read as none: main then leaves whatever runs alone
 * and starts on a free port, so a bad record never stops a process. Only the
 * user's own file is read (`readOwnTextFileSync`): one another account wrote,
 * or a link to one, while an older build left the home open, reads as none,
 * and so does one at or below another account's FUSE mount, before any
 * lookup there. One whose owner Cowork could not check is reported and read
 * as none too.
 */
export function readServerRecord(file: string): RecordedServer | null {
  let text: string | null;
  try {
    text = readOwnTextFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      diagnostic('main.server-record', 'WARNING', 'server_record_read_failed', err);
    }
    return null;
  }
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecordedServer(parsed)) return parsed;
  } catch { /* reported below */ }
  diagnostic('main.server-record', 'WARNING', 'server_record_invalid', '[server] the recorded server process is unreadable; leaving it');
  return null;
}

/** Forget the record, but only while it still names `pid`: a later spawn's
 *  record stays. Nothing is removed where the file is refused
 *  (`throwIfFileRefused`), as at or below another account's FUSE mount. */
export function clearServerRecord(file: string, pid: number): void {
  const record = readServerRecord(file);
  if (record && record.pid !== pid) return;
  try {
    throwIfFileRefused(file);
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

/* A record whose process could not be checked moves here, beside the
   record, so the next launch checks it again: the spawn that follows writes
   its own record over the old one. One slot; a later unchecked record
   replaces it. */
function uncheckedFile(file: string): string {
  return `${file}.unchecked`;
}

/** Whether a recorded server whose process could not be checked was left
 *  running (uncheckedFile). It may still hold its store's database, on a port
 *  this launch does not use. */
export function uncheckedServerLeft(file: string): boolean {
  return readServerRecord(uncheckedFile(file)) !== null;
}

/**
 * Stop the server an earlier app process recorded, with its children, if that
 * process is still the one main spawned. Returns the pid that is still running
 * after the attempt, or null when nothing recorded is left.
 *
 * Main stops it only when all of these hold:
 * - the record names this build's server command (`expected`);
 * - the process is the one main spawned: it started when the record says
 *   (the pid and its start time name one process, through an `exec` of a
 *   version-manager shim too), or, for a record without a start time, it
 *   still runs the recorded command.
 *
 * A process whose start time or command line can't be read is left running,
 * and its record is kept for the next launch (uncheckedFile).
 *
 * A record whose process is gone is forgotten. Its process group is not
 * signaled: once the group dies out, the OS can give its id to an unrelated
 * process's group. The server stops its own children before it exits, also
 * on a forced exit.
 */
export async function stopRecordedServer(file: string, expected: ServerCommand | null): Promise<number | null> {
  const earlier = await stopOne(uncheckedFile(file), file, expected);
  const survivor = await stopOne(file, file, expected);
  return survivor ?? earlier;
}

async function stopOne(source: string, file: string, expected: ServerCommand | null): Promise<number | null> {
  const record = readServerRecord(source);
  if (!record) return null;
  if (!isAlive(record.pid)) {
    clearServerRecord(source, record.pid);
    return null;
  }
  const leave = (why: string): null => {
    diagnostic('main.server-record', 'INFO', 'server_record_names_another_process', `[server] pid ${record.pid} ${why}; leaving it`);
    clearServerRecord(source, record.pid);
    return null;
  };
  if (!expected || !sameCommand(record, expected)) return leave('was recorded with another server command than this build runs');
  const identity = await processIdentity(record.pid);
  if (identity === null || (record.startedAt !== null && identity.startedAt === null)) {
    diagnostic('main.server-record', 'WARNING', 'server_record_process_unchecked', `[server] pid ${record.pid} could not be checked; leaving it, and checking it again at the next launch`);
    if (source !== uncheckedFile(file)) {
      writeServerRecord(uncheckedFile(file), record);
      clearServerRecord(source, record.pid);
    }
    return null;
  }
  if (record.startedAt !== null) {
    if (identity.startedAt !== record.startedAt) return leave('started after the recorded server');
  } else if (!runsRecordedCommand(identity.commandLine, record)) {
    return leave('no longer runs the recorded server');
  }
  diagnostic('main.server-record', 'INFO', 'server_stopping_recorded_server', `[server] stopping the server an earlier launch left running (pid ${record.pid})`);
  if (await stopProcessTree(record.pid)) {
    clearServerRecord(source, record.pid);
    return null;
  }
  return record.pid;
}
