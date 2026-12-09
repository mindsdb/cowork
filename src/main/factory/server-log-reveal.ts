import * as fs from 'fs';
import * as path from 'path';
import { shell } from 'electron';
import { diagnostic } from '../../shared/diagnostics';
import { getServerLogPath } from '../server-process';

/* Shows the sidecar's log in the file manager for the start failure screen's
   Show the log, as Help > Reveal Logs does in app.ts. showItemInFolder needs the file to
   exist; before the server has ever started there's no log yet, so it opens
   the logs directory instead. getServerLogPath() is a pure getter, so the
   directory is created first. Never rejects: a failure is logged here. */
export async function revealServerLog(): Promise<void> {
  try {
    const logPath = getServerLogPath();
    if (fs.existsSync(logPath)) {
      shell.showItemInFolder(logPath);
      return;
    }
    const logDir = path.dirname(logPath);
    fs.mkdirSync(logDir, { recursive: true });
    const failure = await shell.openPath(logDir);
    if (failure) diagnostic('main.server-log', 'WARNING', 'server_log_folder_did_not_open');
  } catch (error) {
    diagnostic('main.server-log', 'WARNING', 'server_log_reveal_failed', error);
  }
}
