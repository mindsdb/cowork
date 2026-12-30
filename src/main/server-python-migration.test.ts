import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { PythonMigrationRecoveryError, recoverPythonEnvironment, replacePythonEnvironment } from './server-python-migration';

let root: string;
let tools: string;
let environment: string;
let launcher: string;
let missingLauncher: string;
let backup: string;
let incomplete: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cowork-python-test-'));
  tools = path.join(root, 'tools');
  environment = path.join(tools, 'cowork-server');
  launcher = path.join(root, 'bin', 'cowork-server');
  missingLauncher = path.join(root, 'bin', 'cowork-code-runtime');
  backup = path.join(root, '.cowork-python-migration-tools');
  incomplete = path.join(root, '.cowork-release-contracts', 'install-incomplete');
  await fs.mkdir(environment, { recursive: true });
  await fs.mkdir(path.dirname(launcher));
  await fs.writeFile(path.join(environment, 'pyvenv.cfg'), 'version_info = 3.13.1');
  await fs.writeFile(path.join(environment, 'uv-receipt.toml'), 'original receipt');
  await fs.writeFile(launcher, 'old executable', { mode: 0o755 });
  await fs.writeFile(path.join(root, 'account-data'), 'keep credentials and database');
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const launchers = () => [launcher, missingLauncher];
const contents = () => fs.readFile(path.join(environment, 'pyvenv.cfg'), 'utf8');
async function overwrite(): Promise<void> {
  await fs.rm(environment, { recursive: true });
  await fs.mkdir(environment);
  await fs.writeFile(path.join(environment, 'pyvenv.cfg'), 'version_info = 3.12.10');
  await fs.writeFile(launcher, 'new executable');
  await fs.writeFile(missingLauncher, 'new entry point');
  await fs.mkdir(path.dirname(incomplete), { recursive: true });
  await fs.writeFile(incomplete, '');
}
async function expectRestored(): Promise<void> {
  expect(await contents()).toContain('3.13');
  expect(await fs.readFile(path.join(environment, 'uv-receipt.toml'), 'utf8')).toBe('original receipt');
  expect(await fs.readFile(launcher, 'utf8')).toBe('old executable');
  if (process.platform !== 'win32') expect((await fs.stat(launcher)).mode & 0o777).toBe(0o755);
  await expect(fs.lstat(missingLauncher)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.lstat(incomplete)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(path.join(root, 'account-data'), 'utf8')).toBe('keep credentials and database');
}

describe('Python environment replacement', () => {
  it('keeps a successful 3.12 environment and removes its backup', async () => {
    expect(await replacePythonEnvironment(tools, launchers(), async () => { await overwrite(); return true; })).toBe(true);
    expect(await contents()).toContain('3.12');
    await expect(fs.lstat(backup)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('restores the environment and launchers when replacement fails', async () => {
    const stop = vi.fn(async () => {});
    expect(await replacePythonEnvironment(tools, launchers(), async () => { await overwrite(); return false; }, stop)).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
    await expectRestored();
  });
  it('restores on an unexpected exception', async () => {
    await expect(replacePythonEnvironment(tools, launchers(), async () => { await overwrite(); throw new Error('failed'); })).rejects.toThrow('failed');
    await expectRestored();
  });
  it('does not touch the original when copying the backup fails', async () => {
    await fs.rm(environment, { recursive: true });
    await expect(replacePythonEnvironment(tools, launchers(), async () => { throw new Error('must not run'); })).rejects.toThrow();
    expect(await fs.readFile(launcher, 'utf8')).toBe('old executable');
    await expect(fs.lstat(backup)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('retains the backup and blocks automatic recovery when an installer may still be writing', async () => {
    await expect(replacePythonEnvironment(tools, launchers(), async () => {
      await overwrite();
      throw new PythonMigrationRecoveryError('installer timeout');
    })).rejects.toThrow(PythonMigrationRecoveryError);
    await expect(recoverPythonEnvironment(tools, launchers())).rejects.toThrow(PythonMigrationRecoveryError);
    expect(await fs.readFile(path.join(backup, 'environment', 'pyvenv.cfg'), 'utf8')).toContain('3.13');
    // Once a person has stopped the uncertain installer, recovery is local.
    await fs.rm(path.join(backup, 'installing'));
    await recoverPythonEnvironment(tools, launchers());
    await expectRestored();
  });
  it('retains a recoverable backup if stopping the server before restore fails', async () => {
    await expect(replacePythonEnvironment(tools, launchers(), async () => { await overwrite(); return false; }, async () => { throw new Error('still running'); })).rejects.toThrow(PythonMigrationRecoveryError);
    expect(await contents()).toContain('3.12');
    await recoverPythonEnvironment(tools, launchers());
    await expectRestored();
  });
  it('refuses to restore into a different launcher directory', async () => {
    await expect(replacePythonEnvironment(tools, launchers(), async () => { await overwrite(); return false; }, async () => { throw new Error('retain backup'); })).rejects.toThrow();
    await expect(recoverPythonEnvironment(tools, [path.join(root, 'other', 'cowork-server')])).rejects.toThrow(PythonMigrationRecoveryError);
    expect(await contents()).toContain('3.12');
  });
  it('preserves symbolic links when the old environment is restored', async () => {
    if (process.platform === 'win32') return; // Windows tools use executable launchers.
    await fs.symlink('pyvenv.cfg', path.join(environment, 'link'));
    await replacePythonEnvironment(tools, launchers(), async () => { await overwrite(); return false; });
    expect(await fs.readlink(path.join(environment, 'link'))).toBe('pyvenv.cfg');
    await expectRestored();
  });
});
