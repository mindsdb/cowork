import { app } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { accountDataRoot } from '../cowork-home';
import { CODEX_SHELL_HOOK_ARG, SEND_GATE_HOOK_ARG, runHookCommand, sendGateFolders } from './cowork-hook';
import { factoryRunEnabled } from './run-mode';
import { isSessionFolder } from './hook-relay';

/* A hook's userData folder on Linux. Nothing can be created under /dev/null,
   so Chromium keeps the hook's profile in memory and leaves no folder behind.
   A temporary folder doesn't work there: Chromium still writes to it while and
   after the hook removes it, and Electron's own SIGTERM exit removes nothing. */
const LINUX_HOOK_PROFILE = '/dev/null/cowork-factory-hook';

export function validHookCommand(args: readonly string[], home: string): boolean {
  const [harness, folder] = args;
  if (harness === CODEX_SHELL_HOOK_ARG) return args.length === 1;
  if (harness === SEND_GATE_HOOK_ARG) {
    const folders = sendGateFolders(args);
    return folders !== null && isSessionFolder(folders.session, home);
  }
  if (args.length !== 2 || !folder) return false;
  if (harness === 'codex') return folder === join(home, 'factory');
  return harness === 'claude' && isSessionFolder(folder, home);
}

export async function runPackagedHook(args: readonly string[]): Promise<void> {
  let profile: string | undefined;
  let status = 1;
  function finish() {
    try {
      if (profile) rmSync(profile, { recursive: true, force: true });
    } finally {
      app.exit(status);
    }
  }
  try {
    if (!factoryRunEnabled()) return;
    if (!validHookCommand(args, accountDataRoot())) return;

    // A long-lived permission request can overlap the desktop and other hooks,
    // so on macOS, the only system with this call, it takes no place in the Dock.
    if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
    if (process.platform !== 'linux') profile = mkdtempSync(join(app.getPath('temp'), 'cowork-factory-hook-'));
    app.setPath('userData', profile ?? LINUX_HOOK_PROFILE);
    app.setPath('sessionData', profile ?? LINUX_HOOK_PROFILE);
    process.once('SIGTERM', finish);
    process.once('SIGHUP', finish);
    const answer = await runHookCommand(args);
    if (answer !== undefined) {
      await new Promise<void>((resolve, reject) => process.stdout.write(answer, error => error ? reject(error) : resolve()));
    }
    status = 0;
  } catch {
    // The caller can have disconnected or the session folder disappeared.
  } finally {
    process.off('SIGTERM', finish);
    process.off('SIGHUP', finish);
    finish();
  }
}
