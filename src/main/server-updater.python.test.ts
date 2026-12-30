import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as cp from 'child_process';

const h = vi.hoisted(() => ({
  before: '3.13.1', after: '3.12.10', installed: false, known: true,
  source: 'pypi', antonSource: true, repository: 'https://github.com/mindsdb/cowork-server.git',
  failInstall: false, timeout: false, probe: '[3, 12]',
}));
vi.mock('fs');
vi.mock('child_process');
vi.mock('./cowork-home', () => ({ buildKind: () => 'prod', coworkHome: () => '/account' }));
vi.mock('./server-auth', () => ({ authHeader: () => ({}) }));
vi.mock('./server-process', () => ({
  startServer: vi.fn(async () => ({ ok: true, port: 26866 })),
  stopServer: vi.fn(async () => {}), isServerRunning: vi.fn(() => false),
  withServerMaintenance: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  prepareServerForPythonMigration: vi.fn(async () => {}),
  forgetServerCapability: vi.fn(), acceptMigrationBackup: vi.fn(async () => {}),
  restoreMigrationBackupAfterStop: vi.fn(async () => null),
}));
vi.mock('./server-release-install', () => ({ lockedServerInstallArgs: (_uv: string, args: string[]) => args }));
vi.mock('./server-python-migration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./server-python-migration')>();
  return {
    ...actual,
    recoverPythonEnvironment: vi.fn(async () => {}),
    replacePythonEnvironment: vi.fn(async (_tools, _launchers, install, beforeRestore) => {
      const ok = await install();
      if (!ok) await beforeRestore();
      return ok;
    }),
  };
});
import { recreateVenvIfUnsupportedPython } from './server-updater';
import { startServer, isServerRunning, prepareServerForPythonMigration, acceptMigrationBackup } from './server-process';
import { PythonMigrationRecoveryError, recoverPythonEnvironment, replacePythonEnvironment } from './server-python-migration';
import { PYTHON_RANGE, isSupportedPython } from './uv-paths';

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(h, { before: '3.13.1', after: '3.12.10', installed: false, known: true, source: 'pypi', antonSource: true, repository: 'https://github.com/mindsdb/cowork-server.git', failInstall: false, timeout: false, probe: '[3, 12]' });
  vi.mocked(startServer).mockResolvedValue({ ok: true, port: 26866 });
  vi.mocked(isServerRunning).mockReturnValue(false);
  vi.mocked(fs.existsSync).mockImplementation(((file: string) => {
    if (String(file).endsWith('direct_url.json')) return h.source === 'git' && (h.antonSource || !String(file).includes('anton_agent'));
    return true;
  }) as never);
  vi.mocked(fs.readdirSync).mockImplementation((() => h.known ? ['cowork_server-0.26.12.9.1rc2.dist-info', 'anton_agent-2.26.12.9.1rc2.dist-info'] : []) as never);
  vi.mocked(fs.readFileSync).mockImplementation(((file: string) => {
    if (String(file).endsWith('pyvenv.cfg')) return `version_info = ${h.installed ? h.after : h.before}`;
    if (String(file).endsWith('direct_url.json')) return JSON.stringify({ url: String(file).includes('anton_agent') ? 'https://github.com/mindsdb/anton.git' : h.repository, vcs_info: { commit_id: (String(file).includes('anton_agent') ? 'b' : 'a').repeat(40) } });
    return '';
  }) as never);
  vi.mocked(cp.execFile).mockImplementation(((_cmd: string, args: string[], _options: unknown, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (args[0] === 'tool' && args[1] === 'dir') callback(null, '/uv/tools\n', '');
    else if (args[0] === '-I') callback(null, h.probe, '');
    else if (args.includes('install')) {
      h.installed = true;
      callback(h.failInstall || h.timeout ? Object.assign(new Error('install failed'), { killed: h.timeout }) : null, '', '');
    } else callback(new Error(`unexpected command: ${args}`), '', '');
    return {};
  }) as never);
});
afterEach(() => vi.unstubAllEnvs());
const installs = () => vi.mocked(cp.execFile).mock.calls.filter((call) => (call[1] as string[]).includes('install'));

describe('desktop Python policy and startup migration', () => {
  it('selects only Python 3.12 patch releases', () => {
    expect(PYTHON_RANGE).toBe('>=3.12,<3.13');
    expect(isSupportedPython(3, 12)).toBe(true);
    for (const minor of [11, 13, 14]) expect(isSupportedPython(3, minor)).toBe(false);
  });
  it('migrates a healthy 3.13 environment without changing its rc server release', async () => {
    expect(await recreateVenvIfUnsupportedPython()).toBe(true);
    expect(recoverPythonEnvironment).toHaveBeenCalled();
    expect(replacePythonEnvironment).toHaveBeenCalled();
    expect(installs()[0][1]).toContain('cowork-server==0.26.12.9.1rc2');
    expect(installs()[0][1]).toEqual(expect.arrayContaining(['--python', '>=3.12,<3.13']));
    expect(startServer).toHaveBeenCalledOnce();
    expect(acceptMigrationBackup).toHaveBeenCalledOnce();
  });
  it('does nothing for an existing 3.12 installation', async () => {
    h.before = '3.12.10';
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(replacePythonEnvironment).not.toHaveBeenCalled();
    expect(installs()).toEqual([]);
  });
  it.each(['1', 'true'])('honors disabled automatic updates (%s) while checking interrupted recovery', async (value) => {
    vi.stubEnv('COWORK_SERVER_DISABLE_AUTOUPDATE', value);
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(recoverPythonEnvironment).toHaveBeenCalled();
    expect(installs()).toEqual([]);
  });
  it('does not replace an explicit custom development source', async () => {
    vi.stubEnv('COWORK_SERVER_PACKAGE', '/development/server');
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(installs()).toEqual([]);
  });
  it('does not install latest stable when the installed release is unknown', async () => {
    h.known = false;
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(installs()).toEqual([]);
  });
  it('keeps both exact Git commits for a source installation', async () => {
    h.source = 'git';
    expect(await recreateVenvIfUnsupportedPython()).toBe(true);
    expect(installs()[0][1]).toContain(`git+https://github.com/mindsdb/cowork-server.git@${'a'.repeat(40)}`);
    expect(installs()[0][1]).not.toContain('cowork-server==0.26.12.9.1rc2');
    expect(vi.mocked(fs.writeFileSync).mock.calls.some((call) => String(call[1]).includes('b'.repeat(40)))).toBe(true);
  });
  it('skips a Git installation whose Anton commit cannot be retained', async () => {
    h.source = 'git'; h.antonSource = false;
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(installs()).toEqual([]);
  });
  it('does not replace a custom repository with the official repository', async () => {
    h.source = 'git'; h.repository = 'https://example.invalid/custom.git';
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(installs()).toEqual([]);
  });
  it.each(['3.13.1', 'unknown'])('rejects an installer that leaves Python %s', async (version) => {
    h.after = version;
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(startServer).not.toHaveBeenCalled();
    expect(acceptMigrationBackup).not.toHaveBeenCalled();
  });
  it.each(['[3, 13]', 'invalid'])('checks the actual interpreter when metadata claims 3.12 (%s)', async (probe) => {
    h.probe = probe;
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(startServer).not.toHaveBeenCalled();
  });
  it('leaves the environment alone if an earlier server cannot be stopped', async () => {
    vi.mocked(prepareServerForPythonMigration).mockRejectedValueOnce(new Error('recorded survivor'));
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(replacePythonEnvironment).not.toHaveBeenCalled();
    expect(installs()).toEqual([]);
  });
  it('does not commit a failed install', async () => {
    h.failInstall = true;
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(startServer).not.toHaveBeenCalled();
  });
  it('stops a failed health-check launch before restoring the old environment', async () => {
    vi.mocked(startServer).mockResolvedValue({ ok: false, reason: 'unhealthy' });
    vi.mocked(isServerRunning).mockReturnValue(true);
    expect(await recreateVenvIfUnsupportedPython()).toBe(false);
    expect(prepareServerForPythonMigration).toHaveBeenCalledTimes(2);
    expect(acceptMigrationBackup).not.toHaveBeenCalled();
  });
  it('blocks boot instead of restoring while a timed-out installer could be writing', async () => {
    h.timeout = true;
    await expect(recreateVenvIfUnsupportedPython()).rejects.toThrow(PythonMigrationRecoveryError);
    expect(startServer).not.toHaveBeenCalled();
  });
  it('blocks boot when a prior interrupted migration cannot safely be recovered', async () => {
    vi.mocked(recoverPythonEnvironment).mockRejectedValueOnce(new PythonMigrationRecoveryError('backup retained'));
    await expect(recreateVenvIfUnsupportedPython()).rejects.toThrow('backup retained');
    expect(installs()).toEqual([]);
    expect(startServer).not.toHaveBeenCalled();
  });
});
