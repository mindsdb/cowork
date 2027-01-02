import * as fs from 'fs';
import * as path from 'path';

import { setDiagnosticSink } from '../shared/diagnostics';

/*
 * Desktop main's own log file. Its diagnostic() lines otherwise go only to the
 * console, which a packaged app keeps nowhere. app.ts starts it once per
 * launch, in the folder that holds the sidecar's cowork-server.log
 * (getServerLogPath in server-process.ts), so Help's Reveal Logs item opens
 * both. The previous launch's file is kept as desktop.log.1, as the sidecar's
 * log keeps its previous run.
 *
 * Each line is appended synchronously, so the lines before a hang or a crash
 * are on disk. Logging never throws: a folder or file that can't be opened
 * leaves the console alone, and a write that fails stops the file.
 */

export const DESKTOP_LOG_NAME = 'desktop.log';

/* Rotates the folder's desktop.log to desktop.log.1, opens a fresh one, and
   sends every diagnostic line to it. Returns the file's path, or null when it
   could not be opened. */
export function startDesktopLog(folder: string): string | null {
  const logPath = path.join(folder, DESKTOP_LOG_NAME);
  let fd: number | null;
  try {
    fs.mkdirSync(folder, { recursive: true });
    try {
      fs.renameSync(logPath, `${logPath}.1`);
    } catch {
      /* The first launch has no file to keep, and a locked file stays as it
         is: rotation must not keep the fresh log from opening. */
    }
    fd = fs.openSync(logPath, 'w', 0o600);
  } catch {
    return null;
  }
  setDiagnosticSink((line) => {
    if (fd === null) return;
    try {
      fs.writeSync(fd, line + '\n');
    } catch {
      const failed = fd;
      fd = null;
      try { fs.closeSync(failed); } catch { /* Already closed or gone. */ }
    }
  });
  return logPath;
}
