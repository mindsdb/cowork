/** Recoverable replacement of the desktop's managed server Python environment.
 * Call only inside the server lifecycle lock, with the server stopped. The
 * backup stays at a fixed sibling of uv's tools directory so the next boot can
 * recover after a process exit. Never copy account data or project environments.
 */
import * as fs from 'fs/promises';
import * as path from 'path';

function backupDir(toolsDir: string): string {
  return path.join(path.dirname(toolsDir), `.cowork-python-migration-${path.basename(toolsDir)}`);
}

async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const copy = (source: string, target: string) => fs.cp(source, target, {
  recursive: true, dereference: false, verbatimSymlinks: true,
});

/** Restore without consuming the backup until every file is back in place.
 * Re-running this after an interrupted restore is safe. A committed migration
 * only needs cleanup; it must never bring the previous interpreter back.
 */
export class PythonMigrationRecoveryError extends Error {}

export async function recoverPythonEnvironment(
  toolsDir: string, launchers: string[], beforeRestore: () => Promise<void> = async () => {},
): Promise<void> {
  try {
    await restore(toolsDir, launchers, beforeRestore);
  } catch (error) {
    throw new PythonMigrationRecoveryError('Cannot restore the previous Python environment; backup retained', { cause: error });
  }
}

function savedFiles(toolsDir: string, launchers: string[]): string[] {
  return [...launchers, path.join(path.dirname(toolsDir), '.cowork-release-contracts', 'install-incomplete')];
}

async function restore(toolsDir: string, launchers: string[], beforeRestore: () => Promise<void>): Promise<void> {
  const backup = backupDir(toolsDir);
  if (!await exists(backup)) return;
  if (!await exists(path.join(backup, 'ready')) || await exists(path.join(backup, 'committed'))) {
    await fs.rm(backup, { recursive: true, force: true });
    return;
  }
  if (await exists(path.join(backup, 'installing'))) {
    throw new Error('An interrupted installer may still be running; stop it before manual recovery');
  }
  const saved: string[] = JSON.parse(await fs.readFile(path.join(backup, 'launchers.json'), 'utf8'));
  const files = savedFiles(toolsDir, launchers);
  // Do not restore paths belonging to a different channel or tool installation.
  if (JSON.stringify(saved) !== JSON.stringify(files)) throw new Error('Python migration launcher paths changed');
  await beforeRestore();
  const environment = path.join(toolsDir, 'cowork-server');
  await fs.rm(environment, { recursive: true, force: true });
  await copy(path.join(backup, 'environment'), environment);
  for (const [index, launcher] of files.entries()) {
    await fs.rm(launcher, { force: true });
    if (await exists(path.join(backup, `launcher-${index}`))) {
      await fs.mkdir(path.dirname(launcher), { recursive: true });
      await copy(path.join(backup, `launcher-${index}`), launcher);
    }
  }
  await fs.rm(backup, { recursive: true, force: true });
}

export async function replacePythonEnvironment(
  toolsDir: string,
  launchers: string[],
  installAndCheck: () => Promise<boolean>,
  beforeRestore: () => Promise<void> = async () => {},
): Promise<boolean> {
  const backup = backupDir(toolsDir);
  if (await exists(backup)) throw new Error('Recover the pending Python migration first');
  const files = savedFiles(toolsDir, launchers);
  const original = await fs.lstat(path.join(toolsDir, 'cowork-server'));
  if (!original.isDirectory() || original.isSymbolicLink()) throw new Error('Managed Python environment must be a real directory');
  await fs.mkdir(backup, { mode: 0o700 });
  // Until ready exists, only copies have been made: the original is untouched.
  try {
    await copy(path.join(toolsDir, 'cowork-server'), path.join(backup, 'environment'));
    for (const [index, launcher] of files.entries()) {
      if (await exists(launcher)) await copy(launcher, path.join(backup, `launcher-${index}`));
    }
    await fs.writeFile(path.join(backup, 'launchers.json'), JSON.stringify(files));
    await fs.writeFile(path.join(backup, 'ready'), '');
  } catch (error) {
    await fs.rm(backup, { recursive: true, force: true });
    throw error;
  }
  let installed: boolean;
  try {
    await fs.writeFile(path.join(backup, 'installing'), '');
    installed = await installAndCheck();
    await fs.rm(path.join(backup, 'installing'));
    if (installed) await fs.writeFile(path.join(backup, 'committed'), '');
  } catch (error) {
    // A timed-out wrapper can leave uv children writing the environment. Keep
    // the backup and block boot instead of restoring concurrently with them.
    if (error instanceof PythonMigrationRecoveryError) throw error;
    await fs.rm(path.join(backup, 'installing'), { force: true });
    await recoverPythonEnvironment(toolsDir, launchers, beforeRestore);
    throw error;
  }
  if (!installed) {
    await recoverPythonEnvironment(toolsDir, launchers, beforeRestore);
    return false;
  }
  // Cleanup failure is recoverable at next boot; installation already succeeded.
  await fs.rm(backup, { recursive: true, force: true }).catch(() => {});
  return true;
}
