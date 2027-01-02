import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as cp from 'child_process';
import * as http from 'http';
import * as https from 'https';
import { EventEmitter } from 'events';

// Integration-style tests for the orchestration entry point only — the
// decision logic itself is tested directly in update-logic.test.ts (qa.md
// §5a rule). server-process pulls in electron; fs/child_process/https are
// mocked so nothing touches real binaries, venvs, or the network.
vi.mock('./server-process', () => ({
  startServer: vi.fn(async () => ({ ok: true, port: 26866 })),
  stopServer: vi.fn(async () => {}),
  isServerRunning: vi.fn(() => false),
  serverRestartPending: vi.fn(() => false),
  // Pass-through: the real one gates startServer during a reinstall; here we
  // just run the wrapped fn so runUv still invokes execFile.
  withServerMaintenance: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  forgetServerCapability: vi.fn(),
  // Whether the sidecar's start refuses the home or its uv; server-process.test.ts covers it.
  serverStartIsRefused: vi.fn(async () => false),
  // The database restore and cleanup around the updater's start of a new build.
  restoreMigrationBackupAfterStop: vi.fn(async () => null),
  acceptMigrationBackup: vi.fn(async () => {}),
}));
// buildKind reaches electron's `app`; stub it so the PyPI stream gate resolves
// without a packaged app (mirrors server-source.test.ts).
vi.mock('./cowork-home', () => ({ buildKind: vi.fn(() => 'prod') }));
/* The probe's headers are the running launch's, which no test here starts;
   mocked at this boundary so probeAuthMismatch sends a fixed set. */
vi.mock('./server-auth', () => ({ authHeader: vi.fn(() => ({})) }));
vi.mock('fs');
vi.mock('child_process');
vi.mock('./server-release-install', () => ({
  lockedServerInstallArgs: vi.fn((_uv: string, args: string[]) => args),
}));
vi.mock('http');
vi.mock('https');

import {
  acceptMigrationBackup,
  forgetServerCapability,
  isServerRunning,
  restoreMigrationBackupAfterStop,
  serverRestartPending,
  serverStartIsRefused,
  startServer,
  stopServer,
} from './server-process';
import { buildKind } from './cowork-home';
import { authHeader } from './server-auth';
import { lockedServerInstallArgs } from './server-release-install';
import {
  maybeUpdateServer,
  repairServerInstall,
  checkForServerUpdate,
  recreateVenvIfUnsupportedPython,
  setUpdateNotifier,
} from './server-updater';

/** Mock https.get to return a canned PyPI JSON body chosen by URL (cowork vs
 *  anton), matching fetchPypiJson's (url, opts, cb) shape. */
function mockPypi(bodyFor: (url: string) => string | null) {
  vi.mocked(https.get).mockImplementation(((url: string, _opts: unknown, cb: (r: unknown) => void) => {
    const body = bodyFor(String(url));
    const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
    res.statusCode = body === null ? 404 : 200;
    res.resume = () => {};
    setTimeout(() => {
      cb(res);
      if (body !== null) res.emit('data', body);
      res.emit('end');
    }, 0);
    const req = { on: () => req, destroy: () => {} };
    return req as never;
  }) as never);
}

/** The invocation order of each `uv tool install` the updater ran. */
function installCallOrders(): number[] {
  const { calls, invocationCallOrder } = vi.mocked(cp.execFile).mock;
  return calls.flatMap((call, i) => {
    const args = call[1];
    return Array.isArray(args) && args[0] === 'tool' && args[1] === 'install' ? [invocationCallOrder[i]] : [];
  });
}

/** Stub http.request for probeAuthMismatch's GET /conversations/ check. A
 *  200 (the default) means "not a mismatch"; mockAuthProbe(401) flips it for
 *  the tests that exercise that path specifically. */
function mockAuthProbe(statusCode: number) {
  vi.mocked(http.request).mockImplementation(((_opts: unknown, cb: (r: unknown) => void) => {
    const res = new EventEmitter() as EventEmitter & { statusCode: number; resume: () => void };
    res.statusCode = statusCode;
    res.resume = () => {};
    setTimeout(() => cb(res), 0);
    const req = { on: () => req, end: () => {}, destroy: () => {} };
    return req as never;
  }) as never);
}

beforeEach(() => {
  vi.stubEnv("LOG_LEVEL", "INFO");
  mockAuthProbe(200);
  // fs is automocked, and the uv overrides file goes in a folder mkdtemp names.
  vi.mocked(fs.mkdtempSync).mockImplementation(((prefix: string) => `${prefix}test`) as never);
});

afterEach(() => {
  for (const call of vi.mocked(cp.execFile).mock.calls) {
    const args = call[1];
    if (Array.isArray(args) && args[0] === 'tool' && args[1] === 'install') {
      expect(lockedServerInstallArgs).toHaveBeenCalledWith(call[0], args);
    }
  }
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  delete process.env.UV_TOOL_DIR; // not covered by the setup-env scrub patterns
});

/** execFile stub for the no-uv tests: where/which (and everything else)
 *  fails, so the PATH fallback comes up empty too — uv is truly absent. */
function mockUvUnresolvable() {
  vi.mocked(cp.execFile).mockImplementation(((
    _cmd: string,
    _args: string[],
    _opts: unknown,
    cb: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    cb(new Error('not found'), '', '');
    return {} as never;
  }) as never);
}

describe('maybeUpdateServer (orchestration)', () => {
  it('is a no-op when COWORK_SERVER_DISABLE_AUTOUPDATE is set', async () => {
    // setup-env scrubs COWORK_SERVER_* before every test, so setting it here
    // cannot leak into other tests.
    process.env.COWORK_SERVER_DISABLE_AUTOUPDATE = '1';
    await expect(maybeUpdateServer()).resolves.toEqual({ updated: false });
  });

  it('reports loudly (never throws) when uv cannot be found', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false); // no uv binary anywhere
    mockUvUnresolvable(); // and not on PATH either
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(maybeUpdateServer()).resolves.toEqual({
      updated: false,
      error: 'uv not found',
    });
    // A machine whose uv lives outside the probed dirs gets NO updates — that
    // must be loud in the logs, not an info-level shrug.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('uv not found'));
  });

  it.each([
    { channel: 'pypi', wasRunning: true, restarting: false },
    { channel: 'pypi', wasRunning: false, restarting: false },
    { channel: 'pypi', wasRunning: false, restarting: true },
    { channel: 'git', wasRunning: true, restarting: false },
    { channel: 'git', wasRunning: false, restarting: false },
    { channel: 'git', wasRunning: false, restarting: true },
    { channel: 'git', wasRunning: true, restarting: false, failure: 'offline' },
    { channel: 'pypi', wasRunning: true, restarting: false, failure: 'offline' },
    { channel: 'pypi', wasRunning: true, restarting: false, failure: 'threw' },
  ])('preserves the prior running state after CA export fails ($channel, running: $wasRunning, restart pending: $restarting, restart failure: $failure)', async ({ channel, wasRunning, restarting, failure }) => {
    const notify = vi.fn();
    setUpdateNotifier(notify);
    if (failure === 'threw') vi.mocked(startServer).mockRejectedValueOnce(new Error('offline'));
    else if (failure) vi.mocked(startServer).mockResolvedValueOnce({ ok: false, reason: 'offline' } as never);
    const previousCommit = 'a'.repeat(40);
    const nextCommit = 'b'.repeat(40);
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(buildKind).mockReturnValue('prod' as never);
    vi.mocked(fs.existsSync).mockImplementation(((p: string) => channel === 'git' || !String(p).endsWith('direct_url.json')) as never);
    vi.mocked(fs.readdirSync).mockReturnValue(['cowork_server-1.0.0.dist-info'] as never);
    vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({ vcs_info: { commit_id: previousCommit, requested_revision: 'main' } }));
    mockPypi(() => JSON.stringify({ info: { version: '1.0.1' }, releases: { '1.0.1': [{}] } }));
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string, args: string[], _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (cmd === 'git') cb(null, `${nextCommit}\trefs/heads/main\n`, '');
      else if (args[0] === 'tool' && args[1] === 'list') cb(null, 'cowork-server v1.0.0\n', '');
      else cb(null, '', '');
      return {} as never;
    }) as never);
    vi.mocked(isServerRunning).mockReturnValueOnce(wasRunning);
    // Read only when the sidecar is not running.
    if (!wasRunning) vi.mocked(serverRestartPending).mockReturnValueOnce(restarting);
    vi.mocked(lockedServerInstallArgs).mockImplementationOnce(() => {
      throw Object.assign(new Error('CA export denied'), { code: 'EACCES' });
    });

    const result = await maybeUpdateServer();

    setUpdateNotifier(() => {});
    expect(result.updated).toBe(false);
    expect(result.error).toContain('CA export denied');
    if (failure) {
      expect(result.outcome).toBe('restore-failed');
      expect(result.error).toContain('offline');
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'error', critical: true, error: expect.stringContaining('Restart the app'),
      }));
    } else {
      expect(result.outcome).toBeUndefined();
      expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ critical: true }));
    }
    expect(lockedServerInstallArgs).toHaveBeenCalledOnce();
    expect(vi.mocked(cp.execFile).mock.calls.filter(([, args]) => Array.isArray(args) && args[0] === 'tool' && args[1] === 'install')).toHaveLength(0);
    expect(stopServer).toHaveBeenCalledTimes(Number(wasRunning || restarting));
    expect(startServer).toHaveBeenCalledTimes(Number(wasRunning || restarting));
    expect(forgetServerCapability).not.toHaveBeenCalled();
    if (wasRunning || restarting) {
      expect(vi.mocked(stopServer).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(lockedServerInstallArgs).mock.invocationCallOrder[0]);
      expect(vi.mocked(startServer).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(lockedServerInstallArgs).mock.invocationCallOrder[0]);
    }
  });

  it.each([true, false])('Git rollback preserves the prior sources (Anton from Git: %s)', async (antonFromGit) => {
    if (!antonFromGit) vi.stubEnv('ANTON_REF', 'explicit-new-branch');
    const OLD_COWORK = 'a'.repeat(40);
    const OLD_ANTON = 'b'.repeat(40);
    const NEW_COWORK = 'c'.repeat(40);

    // Installed state: git install of both dists at the OLD commits.
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true); // uv binary + site-packages
    vi.mocked(fs.readdirSync).mockReturnValue([
      'cowork_server-0.1.12.dist-info',
      ...(antonFromGit ? ['anton_agent-1.0.0.dist-info'] : []),
    ] as never);
    vi.mocked(fs.readFileSync).mockImplementation(((p: string) =>
      JSON.stringify({
        vcs_info: {
          commit_id: String(p).includes('cowork_server-') ? OLD_COWORK : OLD_ANTON,
          requested_revision: 'main',
        },
      })) as never);

    // Remote state: cowork moved to NEW_COWORK, anton unchanged. All uv
    // install invocations succeed.
    const execCalls: string[][] = [];
    const installEnvs: (NodeJS.ProcessEnv | undefined)[] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      opts: { env?: NodeJS.ProcessEnv },
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      if (cmd !== 'git' && args[0] === 'tool' && args[1] === 'install') {
        installEnvs.push(opts?.env);
      }
      if (cmd === 'git') {
        const sha = args[1].includes('cowork-server.git') ? NEW_COWORK : OLD_ANTON;
        cb(null, `${sha}\trefs/heads/main\n`, '');
      } else {
        cb(null, '', ''); // uv tool install → success
      }
      return {} as never;
    }) as never);

    // The updated server fails its health check; the rollback install boots.
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'health check failed' } as never)
      .mockResolvedValueOnce({ ok: true, port: 26866 } as never);

    const result = await maybeUpdateServer();

    expect(result.updated).toBe(false);
    expect(result.previousVersion).toBe(OLD_COWORK);
    expect(result.error).toBe('New commit failed to start: health check failed');

    // First install: the configured ref (main), no anton override. Rollback
    // install: pinned to the EXACT prior commits — cowork positional, anton
    // repointed via a UV_OVERRIDE file (a bad update must never strand the
    // user). The override goes through the env, not argv, so uv resolves it
    // without a "conflicting URLs" abort and regardless of its version.
    const installs = execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install');
    expect(installs).toHaveLength(2);
    expect(installs[0]).toContain(`git+https://github.com/mindsdb/cowork-server.git@${NEW_COWORK}`);
    expect(installs[1]).toContain(`git+https://github.com/mindsdb/cowork-server.git@${OLD_COWORK}`);

    // Both the update and rollback bind the recorded Git selections.
    expect(installEnvs[0]?.UV_OVERRIDE).toBeTruthy();
    expect(Boolean(installEnvs[1]?.UV_OVERRIDE)).toBe(antonFromGit);

    // The rollback's override file was written with the exact prior anton commit.
    const overrideWrites = vi
      .mocked(fs.writeFileSync)
      .mock.calls.map((c) => String(c[1]));
    expect(
      overrideWrites.some((c) =>
        c.includes(`anton-agent @ git+https://github.com/mindsdb/anton.git@${OLD_ANTON}`),
      ),
    ).toBe(antonFromGit);
    // Each overrides folder is removed once its uv install has exited.
    const overrideFolders = vi.mocked(fs.mkdtempSync).mock.results.map((r) => r.value as string);
    expect(overrideFolders).toHaveLength(antonFromGit ? 2 : 1);
    for (const folder of overrideFolders) {
      expect(fs.rmSync).toHaveBeenCalledWith(folder, { recursive: true, force: true });
    }

    // And the rolled-back server was started again (recovery, not a dead app).
    expect(vi.mocked(startServer)).toHaveBeenCalledTimes(2);
  });

  /*
   * ENG-2852: /health is exempt from auth by design, so a passing health
   * check alone can't tell an auth-mismatched sidecar (COWORK_REQUIRE_AUTH
   * on, this shell holding no matching token — e.g. a shell old enough to
   * predate server-auth.ts) from a genuinely healthy one. Before this fix,
   * startServer() resolving {ok: true} was the update's only signal, so this
   * exact case reported success while every route but /health then 401'd.
   */
  /** A git install one cowork commit behind its remote. */
  function gitInstallBehindRemote(): void {
    const OLD_COWORK = 'a'.repeat(40);
    const OLD_ANTON = 'b'.repeat(40);
    const NEW_COWORK = 'c'.repeat(40);

    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([
      'cowork_server-0.1.12.dist-info',
      'anton_agent-1.0.0.dist-info',
    ] as never);
    vi.mocked(fs.readFileSync).mockImplementation(((p: string) =>
      JSON.stringify({
        vcs_info: {
          commit_id: String(p).includes('cowork_server-') ? OLD_COWORK : OLD_ANTON,
          requested_revision: 'main',
        },
      })) as never);

    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (cmd === 'git') {
        const sha = args[1].includes('cowork-server.git') ? NEW_COWORK : OLD_ANTON;
        cb(null, `${sha}\trefs/heads/main\n`, '');
      } else {
        cb(null, '', '');
      }
      return {} as never;
    }) as never);
  }

  it('rolls back when the update answers /health but 401s on an authenticated route', async () => {
    gitInstallBehindRemote();

    // Both the updated server AND the rolled-back one answer /health fine —
    // the mismatch has to be caught by the authenticated probe, not by
    // startServer() failing outright. The probe only runs on the freshly
    // updated server, not again after rollback, so a single 401 stub covers
    // the whole test.
    vi.mocked(startServer).mockResolvedValue({ ok: true, port: 26866 } as never);
    mockAuthProbe(401);

    const result = await maybeUpdateServer();

    expect(result.updated).toBe(false);
    expect(result.error).toContain('auth mismatch');
    // The rollback path ran: prior commits reinstalled, server started twice.
    expect(vi.mocked(startServer)).toHaveBeenCalledTimes(2);
  });

  it("probes with the new launch's own headers, so a correct launch keeps the update", async () => {
    gitInstallBehindRemote();
    const launchHeaders = { Authorization: `Bearer ${'d4'.repeat(32)}`, 'X-Cowork-Window-Proof': 'e5'.repeat(32) };
    vi.mocked(authHeader).mockReturnValueOnce(launchHeaders);
    vi.mocked(startServer).mockResolvedValue({ ok: true, port: 26866 } as never);

    const result = await maybeUpdateServer();

    expect(result.updated).toBe(true);
    expect(vi.mocked(startServer)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(http.request)).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/api/v1/conversations/', headers: launchHeaders }),
      expect.any(Function),
    );
  });

  it('leaves the Git install running if a new task needs confirmation', async () => {
    gitInstallBehindRemote();
    vi.mocked(isServerRunning).mockReturnValueOnce(true);
    const confirmation = { confirm: true as const, runningTasks: 1 };

    expect(await maybeUpdateServer(async () => confirmation)).toEqual({ updated: false, confirmation });
    expect(stopServer).not.toHaveBeenCalled();
    expect(lockedServerInstallArgs).not.toHaveBeenCalled();
  });

  it('stops a build that fails the auth probe before it puts the database back and reinstalls', async () => {
    gitInstallBehindRemote();
    vi.mocked(startServer).mockResolvedValue({ ok: true, port: 26866 } as never);
    vi.mocked(restoreMigrationBackupAfterStop).mockResolvedValueOnce({ status: 'restored' });
    mockAuthProbe(401);

    const result = await maybeUpdateServer();

    expect(result.outcome).toBe('rolled-back');
    /* Without the stop, the reinstall ran under the live server and the
       rollback's startServer() returned at once on the build it rejected. */
    const [stop] = vi.mocked(stopServer).mock.invocationCallOrder;
    const [restore] = vi.mocked(restoreMigrationBackupAfterStop).mock.invocationCallOrder;
    const [, rollbackInstall] = installCallOrders();
    const [newBuild, previousBuild] = vi.mocked(startServer).mock.invocationCallOrder;
    expect(newBuild).toBeLessThan(stop);
    expect(stop).toBeLessThan(restore);
    expect(restore).toBeLessThan(rollbackInstall);
    expect(rollbackInstall).toBeLessThan(previousBuild);
    expect(vi.mocked(startServer).mock.calls).toEqual([[{ holdMigrationBackup: true }], []]);
    expect(acceptMigrationBackup).not.toHaveBeenCalled();
  });

  it('starts the previous build after the failed start put the database back, with no second restore', async () => {
    gitInstallBehindRemote();
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'exited', databaseRestore: { status: 'restored' } } as never)
      .mockResolvedValueOnce({ ok: true, port: 26866 } as never);

    const result = await maybeUpdateServer();

    expect(result.outcome).toBe('rolled-back');
    expect(vi.mocked(startServer).mock.calls).toEqual([[{ holdMigrationBackup: true }], []]);
    const [, rollbackInstall] = installCallOrders();
    expect(vi.mocked(startServer).mock.invocationCallOrder[1]).toBeGreaterThan(rollbackInstall);
    expect(restoreMigrationBackupAfterStop).not.toHaveBeenCalled();
    expect(acceptMigrationBackup).not.toHaveBeenCalled();
  });

  it.each([
    { previousStarts: false, outcome: 'database-restore-failed' },
    { previousStarts: true, outcome: 'rolled-back' },
  ])('reports a database that could not be put back as $outcome when the previous build starts: $previousStarts', async ({ previousStarts, outcome }) => {
    gitInstallBehindRemote();
    const notify = vi.fn();
    setUpdateNotifier(notify);
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'exited', databaseRestore: { status: 'failed', reason: 'replace', error: 'EBUSY' } } as never)
      .mockResolvedValueOnce((previousStarts
        ? { ok: true, port: 26866 }
        : { ok: false, reason: 'not started', databaseRestore: { status: 'failed', reason: 'backup-missing' } }) as never);

    const result = await maybeUpdateServer();

    expect(result.outcome).toBe(outcome);
    const critical = notify.mock.calls.filter(([payload]) => payload?.critical === true);
    expect(critical).toHaveLength(previousStarts ? 0 : 1);
    if (!previousStarts) expect(critical[0][0].error).toContain('pre-migration backup');
    setUpdateNotifier(() => {});
  });

  it('reports a database the rollback\'s start put back before its spawn as restored, even when that start fails', async () => {
    gitInstallBehindRemote();
    const notify = vi.fn();
    setUpdateNotifier(notify);
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'exited', databaseRestore: { status: 'failed', reason: 'server-not-stopped' } } as never)
      .mockResolvedValueOnce({ ok: false, reason: 'exited during startup', databaseRestore: { status: 'restored' } } as never);

    const result = await maybeUpdateServer();

    expect(result.outcome).toBe('restore-failed');
    const critical = notify.mock.calls.filter(([payload]) => payload?.critical === true);
    expect(critical).toHaveLength(1);
    expect(critical[0][0].error).toContain('exited during startup');
    setUpdateNotifier(() => {});
  });

  it('never puts a database back when the installation failed before any start', async () => {
    gitInstallBehindRemote();
    let installs = 0;
    const plain = vi.mocked(cp.execFile).getMockImplementation()!;
    vi.mocked(cp.execFile).mockImplementation(((cmd: string, args: string[], opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
      if (args[0] === 'tool' && args[1] === 'install' && (installs += 1) === 1) {
        cb(new Error('verification failed'), '', 'Installed inventory differs');
        return {} as never;
      }
      return plain(cmd, args, opts as never, cb as never);
    }) as never);

    const result = await maybeUpdateServer();

    expect(result.outcome).toBe('rolled-back');
    expect(restoreMigrationBackupAfterStop).not.toHaveBeenCalled();
    expect(vi.mocked(startServer).mock.calls).toEqual([[]]);
    expect(acceptMigrationBackup).not.toHaveBeenCalled();
  });

  it('deletes the backup only once the auth probe accepts the build', async () => {
    gitInstallBehindRemote();
    vi.mocked(startServer).mockResolvedValue({ ok: true, port: 26866 } as never);

    expect((await maybeUpdateServer()).updated).toBe(true);

    expect(vi.mocked(startServer).mock.calls).toEqual([[{ holdMigrationBackup: true }]]);
    expect(acceptMigrationBackup).toHaveBeenCalledOnce();
    const [probe] = vi.mocked(http.request).mock.invocationCallOrder;
    expect(vi.mocked(acceptMigrationBackup).mock.invocationCallOrder[0]).toBeGreaterThan(probe);
    expect(restoreMigrationBackupAfterStop).not.toHaveBeenCalled();
  });
});

describe('uv-unresolvable bails are loud', () => {
  // Every recovery/update entry point no-ops when uv is missing from the
  // probed locations AND from PATH. Each bail must warn: these paths run
  // unattended, and a silent no-op looks identical to "nothing to do" in a
  // support log.
  it('checkForServerUpdate flags the error and warns', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    mockUvUnresolvable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(checkForServerUpdate()).resolves.toEqual({
      updateAvailable: false,
      error: true,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('uv not found'));
  });

  it('recreateVenvIfUnsupportedPython returns false and warns', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    mockUvUnresolvable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(recreateVenvIfUnsupportedPython()).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('uv not found'));
  });
});

/* A start refused for the home, or for its uv, names what to do; the updater
 * running uv against that environment would change, or run, what another
 * account could write. */
describe('while the sidecar’s start is refused', () => {
  /* An installed 0.26.7.27.1, a newer 0.26.7.28.1 on PyPI, and uv answering every call. */
  function newerRelease(): void {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockImplementation(((p: string) => !String(p).endsWith('direct_url.json')) as never);
    vi.mocked(fs.readdirSync).mockReturnValue(['cowork_server-0.26.7.27.1.dist-info'] as never);
    vi.mocked(fs.readFileSync).mockReturnValue('' as never);
    mockPypi(() => JSON.stringify({ info: { version: '0.26.7.28.1' }, releases: { '0.26.7.27.1': [{}], '0.26.7.28.1': [{}] } }));
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string, args: string[], _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, args[0] === 'tool' && args[1] === 'list' ? 'cowork-server v0.26.7.27.1\n' : '', '');
      return {} as never;
    }) as never);
  }
  const uvCalls = () => vi.mocked(cp.execFile).mock.calls.filter(([, args]) => Array.isArray(args) && args[0] === 'tool');

  it('runs neither the version probe nor repair after startup was refused', async () => {
    newerRelease();
    vi.mocked(serverStartIsRefused).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    await expect(recreateVenvIfUnsupportedPython()).resolves.toBe(false);
    await expect(repairServerInstall('ModuleNotFoundError: No module named cowork')).resolves.toBe(false);
    expect(uvCalls()).toEqual([]);
  });

  it('runs no update check against the refused uv', async () => {
    newerRelease();
    vi.mocked(serverStartIsRefused).mockResolvedValueOnce(true);

    await expect(checkForServerUpdate()).resolves.toEqual({ updateAvailable: false });
    expect(uvCalls()).toEqual([]);
  });

  it('applies no server update to the refused uv', async () => {
    newerRelease();
    vi.mocked(serverStartIsRefused).mockResolvedValueOnce(true);

    await expect(maybeUpdateServer()).resolves.toEqual({ updated: false });
    expect(uvCalls()).toEqual([]);
    expect(stopServer).not.toHaveBeenCalled();
  });

  it('runs no rollback when the restart after the update is refused', async () => {
    newerRelease();
    vi.mocked(startServer).mockResolvedValueOnce({ ok: false, reason: 'Cowork could not remove /home/u/.cowork/uv.', refused: true } as never);

    const result = await maybeUpdateServer();

    expect(result).toMatchObject({ updated: false, previousVersion: '0.26.7.27.1', newVersion: '0.26.7.28.1', error: "The sidecar's start was refused: Cowork could not remove /home/u/.cowork/uv." });
    const installs = uvCalls().filter(([, args]) => (args as string[])[1] === 'install');
    expect(installs).toHaveLength(1);
    expect(installs[0][1]).toContain('cowork-server==0.26.7.28.1');
    expect(startServer).toHaveBeenCalledTimes(1);
  });
});

describe('PyPI releases keep the server and Anton selection together', () => {
  it.each([false, true])('ignores standalone Anton releases (installed contract: %s)', async (hasContract) => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockImplementation(((p: string) => {
      if (String(p).endsWith('direct_url.json')) return false;
      if (String(p).endsWith('release-requirements.txt')) return hasContract;
      return true;
    }) as never);
    vi.mocked(fs.readdirSync).mockReturnValue([
      'cowork_server-0.26.7.27.1.dist-info',
      'anton_agent-2.26.7.27.1.dist-info',
    ] as never);
    vi.mocked(fs.readFileSync).mockReturnValue('Requires-Dist: anton-agent<3,>=2.26.6.30.1\n');
    mockPypi((url) => url.includes('/anton-agent/')
      ? JSON.stringify({ releases: { '2.26.7.27.1': [{}], '2.26.7.27.2': [{}] } })
      : JSON.stringify({ info: { version: '0.26.7.27.1' }, releases: { '0.26.7.27.1': [{}] } }));
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string, args: string[], _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, args[0] === 'tool' && args[1] === 'list' ? 'cowork-server v0.26.7.27.1\n' : '', '');
      return {} as never;
    }) as never);

    await expect(checkForServerUpdate()).resolves.toEqual({
      updateAvailable: false,
      currentVersion: '0.26.7.27.1',
      latestVersion: '0.26.7.27.1',
      component: 'cowork-server',
    });
    await expect(maybeUpdateServer()).resolves.toEqual({ updated: false });
    expect(lockedServerInstallArgs).not.toHaveBeenCalled();
    expect(vi.mocked(https.get).mock.calls.every(([url]) => !String(url).includes('/anton-agent/'))).toBe(true);
  });
});

describe('repairServerInstall (orchestration)', () => {
  // Regression: a venv that's installed, current, and on a supported Python but
  // still won't boot (corrupt/partial env — e.g. FastAPI's annotated-doc landed
  // as an empty namespace package that ImportErrors at startup) slipped through
  // every recovery path. repairServerInstall does a clean --force --reinstall on
  // the same source so the boot flow can retry. It never starts the server
  // itself (the caller owns that), and never throws.
  //
  // It reinstalls ONLY when the crash log looks like a broken install — a
  // migration/port/config failure must not trigger a (pointless, possibly
  // env-corrupting) reinstall.
  const BROKEN = "ImportError: cannot import name 'Doc' from 'annotated_doc' (unknown location)";
  const MIGRATION = "alembic.script.revision.ResolutionError: No such revision or branch 'e8b3c5d7a9f1'";

  it('is a no-op when COWORK_SERVER_DISABLE_AUTOUPDATE is set', async () => {
    process.env.COWORK_SERVER_DISABLE_AUTOUPDATE = '1';
    await expect(repairServerInstall(BROKEN)).resolves.toBe(false);
  });

  it('does NOT reinstall for a non-install failure (e.g. an Alembic migration error)', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      cb(null, '', '');
      return {} as never;
    }) as never);

    await expect(repairServerInstall(MIGRATION)).resolves.toBe(false);
    // The gate fires before any uv work — no reinstall, no venv churn.
    expect(execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install')).toHaveLength(0);
  });

  it('returns false and warns (never throws) when uv cannot be found', async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false); // no uv binary anywhere
    mockUvUnresolvable(); // and not on PATH either
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(repairServerInstall(BROKEN)).resolves.toBe(false);
    // A repairable broken install that silently isn't repaired is
    // undiagnosable from the logs — the bail must say why.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('uv not found'));
  });

  it('repairs using a PATH-only uv when the probed locations are empty', async () => {
    // uv preinstalled via winget/scoop/pip: nothing at the probed dirs, but
    // where/which resolves it — the repair must run with that uv, not bail.
    const PATH_UV = '/custom/tools/uv';
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      // POSIX findOnPath shells to `/bin/sh -c 'command -v "$1"' -- <cmd>`
      // rather than a separate `which` binary; win32 still uses `where <cmd>`.
      if (cmd === 'where' || cmd === '/bin/sh') {
        const target = cmd === 'where' ? args[0] : args[args.length - 1];
        if (target === 'uv') cb(null, `${PATH_UV}\n`, '');
        else cb(new Error(`${target} not found`), '', '');
      } else if (args[0] === 'tool' && args[1] === 'dir') {
        cb(null, '/fake/uv/tools\n', '');
      } else if (args[0] === 'tool' && args[1] === 'list') {
        cb(null, 'cowork-server v0.26.8.2.1\n- cowork-server\n', '');
      } else {
        cb(null, '', ''); // uv tool install → success
      }
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    const installs = execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install');
    expect(installs).toHaveLength(1);
    // The reinstall ran with the PATH-resolved uv, pinned to the installed version.
    expect(installs[0][0]).toBe(PATH_UV);
    expect(installs[0]).toContain('cowork-server==0.26.8.2.1');
  });

  it('reinstalls from PyPI and returns true when the venv has no vcs_info', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true); // uv binary + site-packages
    // No cowork_server dist-info → readVcsInfo returns null → PyPI channel.
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);

    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      if (args[0] === 'tool' && args[1] === 'dir') {
        cb(null, '/fake/uv/tools\n', ''); // uv tool dir
      } else {
        cb(null, '', ''); // uv tool install → success
      }
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    const installs = execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install');
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain('cowork-server');
    expect(installs[0]).toContain('--force');
    expect(installs[0]).toContain('--reinstall');
    // Repair does NOT start the server — the boot flow retries start itself.
    expect(vi.mocked(startServer)).not.toHaveBeenCalled();
  });

  it('forgets the replaced server\'s marker answer before the reinstall runs', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);
    let forgottenBeforeInstall = false;
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === 'tool' && args[1] === 'install') {
        forgottenBeforeInstall = vi.mocked(forgetServerCapability).mock.calls.length > 0;
      }
      cb(null, args[0] === 'tool' && args[1] === 'dir' ? '/fake/uv/tools\n' : '', '');
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    expect(forgottenBeforeInstall).toBe(true);
  });

  it('repairs the exact installed Git commit instead of the configured moving ref', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue(['cowork_server-0.1.12.dist-info'] as never);
    vi.mocked(fs.readFileSync).mockImplementation((() =>
      JSON.stringify({ vcs_info: { commit_id: 'a'.repeat(40), requested_revision: 'main' } })) as never);

    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      if (args[0] === 'tool' && args[1] === 'dir') cb(null, '/fake/uv/tools\n', '');
      else cb(null, '', '');
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    const installs = execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install');
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain(`git+https://github.com/mindsdb/cowork-server.git@${'a'.repeat(40)}`);
    expect(installs[0]).toContain('--reinstall');
  });

  it('returns false when the reinstall command fails', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === 'tool' && args[1] === 'dir') cb(null, '/fake/uv/tools\n', '');
      else cb(new Error('network error'), '', 'resolution failed'); // install fails
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(false);
  });

  it('asks uv for an uncoloured tools dir, since forced colour wins over NO_COLOR', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);
    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push(args);
      if (args[0] === 'tool' && args[1] === 'dir') cb(null, '/fake/uv/tools\n', '');
      else cb(null, '', '');
      return {} as never;
    }) as never);

    await repairServerInstall(BROKEN);

    const toolDirCalls = execCalls.filter((args) => args[0] === 'tool' && args[1] === 'dir');
    expect(toolDirCalls.length).toBeGreaterThan(0);
    for (const args of toolDirCalls) expect(args).toEqual(['tool', 'dir', '--color', 'never']);
  });

  /* By default uv builds on a system interpreter when it has no managed one
   * installed. Every install the updater runs (`runUv`), a repair among them,
   * asks uv for its managed interpreters only. */
  it('reinstalls only on an interpreter uv manages', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);
    const installEnvs: (NodeJS.ProcessEnv | undefined)[] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string,
      args: string[],
      opts: { env?: NodeJS.ProcessEnv } | undefined,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === 'tool' && args[1] === 'install') installEnvs.push(opts?.env);
      cb(null, args[0] === 'tool' && args[1] === 'dir' ? '/fake/uv/tools\n' : '', '');
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    expect(installEnvs.map((env) => env?.UV_PYTHON_PREFERENCE)).toEqual(['only-managed']);
  });
});

describe('stream repair — prod install stranded on a pre-release', () => {
  // An rc sorts above the stable stream, so a stranded prod install reads
  // "up to date" forever; the repair must fix it and touch nothing else.
  const RC = '0.1.12.1rc7';
  const STABLE = '0.1.10.1';
  const NEWER_RC = '0.1.12.1rc8';
  const BROKEN = "ModuleNotFoundError: No module named 'fastapi'";

  // clearAllMocks clears calls, not return values — a kind set in one test
  // would otherwise leak into the next, so pin the default back to prod.
  beforeEach(() => {
    vi.mocked(buildKind).mockReturnValue('prod' as never);
  });

  function installOnPypiChannel(installed: string, opts: { pypiDown?: boolean; net?: { dead: boolean } } = {}) {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    // direct_url.json absent → readVcsInfo null → PyPI channel.
    vi.mocked(fs.existsSync).mockImplementation(((p: string) => !String(p).endsWith('direct_url.json')) as never);
    vi.mocked(fs.readdirSync).mockReturnValue([
      `cowork_server-${installed}.dist-info`,
      'anton_agent-0.9.5.dist-info',
    ] as never);
    vi.mocked(fs.readFileSync).mockReturnValue('' as never);
    mockPypi((url) => {
      if (opts.pypiDown || opts.net?.dead) return null;
      if (url.includes(`/cowork-server/${STABLE}/`)) return JSON.stringify({ info: { requires_dist: ['anton-agent<1,>=0.9'] } });
      if (url.includes(`/cowork-server/${RC}/`)) return JSON.stringify({ info: { requires_dist: ['anton-agent==0.9.5rc1'] } });
      if (url.includes(`/cowork-server/${NEWER_RC}/`)) return JSON.stringify({ info: { requires_dist: ['anton-agent==0.9.5rc2'] } });
      if (url.includes('/cowork-server/json')) {
        return JSON.stringify({
          info: { version: STABLE },
          releases: { [STABLE]: [{}], [RC]: [{}], [NEWER_RC]: [{}] },
        });
      }
      return null;
    });
  }

  function mockUv(installed: string, onInstall?: () => void): string[][] {
    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      if (args[0] === 'tool' && args[1] === 'install') onInstall?.();
      if (args[0] === 'tool' && args[1] === 'list') cb(null, `cowork-server v${installed}\n`, '');
      else if (args[0] === 'tool' && args[1] === 'dir') cb(null, '/fake/uv/tools\n', '');
      else cb(null, '', '');
      return {} as never;
    }) as never);
    return execCalls;
  }

  function installCalls(execCalls: string[][]): string[][] {
    return execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install');
  }

  it('keeps the PyPI server running when the final task count is unavailable', async () => {
    installOnPypiChannel('0.1.9.1');
    const calls = mockUv('0.1.9.1');
    vi.mocked(isServerRunning).mockReturnValueOnce(true);
    const confirmation = { confirm: true as const, runningTasks: null };

    expect(await maybeUpdateServer(async () => confirmation)).toEqual({ updated: false, confirmation });
    expect(stopServer).not.toHaveBeenCalled();
    expect(installCalls(calls)).toEqual([]);
  });

  it('repairs a prod install holding a pre-release down to the latest stable', async () => {
    installOnPypiChannel(RC);
    const execCalls = mockUv(RC);

    const result = await maybeUpdateServer();

    expect(result).toEqual({ updated: true, previousVersion: RC, newVersion: STABLE, repair: true });
    const installs = installCalls(execCalls);
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain(`cowork-server==${STABLE}`);
  });

  it('restarts the untouched prior server after a preflight-only failure', async () => {
    installOnPypiChannel(RC);
    vi.mocked(isServerRunning).mockReturnValueOnce(true);
    let installs = 0;
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string, args: string[], _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === 'tool' && args[1] === 'list') cb(null, `cowork-server v${RC}\n`, '');
      else if (args[0] === 'tool' && args[1] === 'install') {
        installs += 1;
        cb(Object.assign(new Error('preflight failed'), { code: 2 }), '', 'Cannot cache rollback wheel: offline');
      } else cb(null, '', '');
      return {} as never;
    }) as never);
    expect((await maybeUpdateServer()).updated).toBe(false);
    expect(installs).toBe(1);
    expect(startServer).toHaveBeenCalledOnce();
  });

  it.each([false, true])('restores the prior release before starting after install verification fails (rollback fails: %s)', async (rollbackFails) => {
    installOnPypiChannel(RC);
    const calls: string[][] = [];
    let installs = 0;
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string, args: string[], _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      calls.push(args);
      if (args[0] === 'tool' && args[1] === 'list') cb(null, `cowork-server v${RC}\n`, '');
      else if (args[0] === 'tool' && args[1] === 'install') {
        installs += 1;
        const failed = installs === 1 || rollbackFails;
        cb(failed ? new Error('verification failed') : null, '', failed ? 'Installed inventory differs' : '');
      } else cb(null, '', '');
      return {} as never;
    }) as never);
    const result = await maybeUpdateServer();
    expect(result.outcome).toBe(rollbackFails ? 'rollback-failed' : 'rolled-back');
    const installed = calls.filter((args) => args[0] === 'tool' && args[1] === 'install');
    expect(installed).toHaveLength(2);
    expect(installed[1]).toContain(`cowork-server==${RC}`);
    expect(startServer).toHaveBeenCalledTimes(rollbackFails ? 0 : 1);
    if (!rollbackFails) {
      expect(vi.mocked(startServer).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(lockedServerInstallArgs).mock.invocationCallOrder.at(-1)!);
    }
  });

  it('restores the pre-release when the stable server refuses to boot', async () => {
    installOnPypiChannel(RC);
    const execCalls = mockUv(RC);
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'exited during startup' } as never)
      .mockResolvedValueOnce({ ok: true, port: 26866 } as never);

    const result = await maybeUpdateServer();

    expect(result.updated).toBe(false);
    expect(result.error).toContain('failed to start');
    const installs = installCalls(execCalls);
    expect(installs).toHaveLength(2);
    expect(installs[0]).toContain(`cowork-server==${STABLE}`);
    expect(installs[1]).toContain(`cowork-server==${RC}`);
    expect(lockedServerInstallArgs).toHaveBeenCalledWith(expect.any(String), installs[1].slice(1));
    expect(vi.mocked(startServer)).toHaveBeenCalledTimes(2);
  });

  it('rollback passes the prior release without another discovery lookup', async () => {
    // The orchestrator passes the exact prior release to the consumer even
    // when the release-discovery endpoint is unavailable during rollback.
    const net = { dead: false };
    installOnPypiChannel(RC, { net });
    const execCalls = mockUv(RC, () => { net.dead = true; });
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'exited during startup' } as never)
      .mockResolvedValueOnce({ ok: true, port: 26866 } as never);

    const result = await maybeUpdateServer();

    expect(result.updated).toBe(false);
    const installs = installCalls(execCalls);
    expect(installs).toHaveLength(2);
    expect(installs[1]).toContain(`cowork-server==${RC}`);
    expect(lockedServerInstallArgs).toHaveBeenCalledWith(expect.any(String), installs[1].slice(1));
  });

  it('stops a release that fails the auth probe before it puts the database back and reinstalls the previous one', async () => {
    vi.mocked(buildKind).mockReturnValue('stable' as never);
    installOnPypiChannel(RC);
    mockUv(RC);
    vi.mocked(startServer).mockResolvedValue({ ok: true, port: 26866 } as never);
    vi.mocked(restoreMigrationBackupAfterStop).mockResolvedValueOnce({ status: 'restored' });
    mockAuthProbe(401);

    const result = await maybeUpdateServer();

    expect(result).toMatchObject({ updated: false, outcome: 'rolled-back', previousVersion: RC, newVersion: NEWER_RC });
    const [stop] = vi.mocked(stopServer).mock.invocationCallOrder;
    const [restore] = vi.mocked(restoreMigrationBackupAfterStop).mock.invocationCallOrder;
    const [, rollbackInstall] = installCallOrders();
    const [newRelease, previousRelease] = vi.mocked(startServer).mock.invocationCallOrder;
    expect(newRelease).toBeLessThan(stop);
    expect(stop).toBeLessThan(restore);
    expect(restore).toBeLessThan(rollbackInstall);
    expect(rollbackInstall).toBeLessThan(previousRelease);
    expect(vi.mocked(startServer).mock.calls).toEqual([[{ holdMigrationBackup: true }], []]);
    expect(acceptMigrationBackup).not.toHaveBeenCalled();
  });

  it('never puts a database back when the release installation failed before any start', async () => {
    installOnPypiChannel(RC);
    let installs = 0;
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string, args: string[], _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (args[0] === 'tool' && args[1] === 'list') cb(null, `cowork-server v${RC}\n`, '');
      else if (args[0] === 'tool' && args[1] === 'install') {
        installs += 1;
        cb(installs === 1 ? new Error('verification failed') : null, '', installs === 1 ? 'Installed inventory differs' : '');
      } else cb(null, '', '');
      return {} as never;
    }) as never);

    expect((await maybeUpdateServer()).outcome).toBe('rolled-back');

    expect(restoreMigrationBackupAfterStop).not.toHaveBeenCalled();
    expect(stopServer).not.toHaveBeenCalled();
    expect(vi.mocked(startServer).mock.calls).toEqual([[]]);
  });

  it('reports a release whose database could not be put back, with the critical banner', async () => {
    installOnPypiChannel(RC);
    mockUv(RC);
    const notify = vi.fn();
    setUpdateNotifier(notify);
    vi.mocked(startServer)
      .mockResolvedValueOnce({ ok: false, reason: 'exited', databaseRestore: { status: 'failed', reason: 'server-not-stopped' } } as never)
      .mockResolvedValueOnce({ ok: false, reason: 'exited during startup' } as never);

    const result = await maybeUpdateServer();

    expect(result.outcome).toBe('database-restore-failed');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ phase: 'error', critical: true }));
    setUpdateNotifier(() => {});
  });

  it('deletes the backup only once the auth probe accepts the release', async () => {
    installOnPypiChannel(RC);
    mockUv(RC);

    expect((await maybeUpdateServer()).updated).toBe(true);

    expect(vi.mocked(startServer).mock.calls).toEqual([[{ holdMigrationBackup: true }]]);
    expect(acceptMigrationBackup).toHaveBeenCalledOnce();
    expect(vi.mocked(acceptMigrationBackup).mock.invocationCallOrder[0])
      .toBeGreaterThan(vi.mocked(http.request).mock.invocationCallOrder[0]);
  });

  it('leaves a staging-ring build on the rc stream (rc to rc updates still apply)', async () => {
    vi.mocked(buildKind).mockReturnValue('stable' as never);
    installOnPypiChannel(RC);
    const execCalls = mockUv(RC);

    const result = await maybeUpdateServer();

    expect(result).toEqual({ updated: true, previousVersion: RC, newVersion: NEWER_RC });
    const installs = installCalls(execCalls);
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain(`cowork-server==${NEWER_RC}`);
  });

  it('checkForServerUpdate reports the repair as an available update (the boot flow gates the apply on it)', async () => {
    installOnPypiChannel(RC);
    mockUv(RC);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(checkForServerUpdate()).resolves.toEqual({
      updateAvailable: true,
      currentVersion: RC,
      latestVersion: STABLE,
      component: 'cowork-server',
      repair: true,
    });

    // The check runs on every boot, so its log alone must answer: which
    // stream, which versions, what the repair is about to do.
    const line = log.mock.calls.map((c) => JSON.parse(String(c[0]))).find((event) => event.event === 'server_version_check');
    expect(line.build_channel).toBe('prod');
    expect(line.server_version).toBe(RC);
    expect(line.agent_version).toBe('0.9.5');
    expect(line).toMatchObject({ outcome: 'repair', target_version: STABLE });
  });

  it('checkForServerUpdate logs the deferred verdict when PyPI is unreachable on an off-stream install', async () => {
    // The runs someone actually digs into a log for are the ones where the
    // app did not fix itself — the line must print before the early return.
    installOnPypiChannel(RC, { pypiDown: true });
    mockUv(RC);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await checkForServerUpdate();

    expect(result.updateAvailable).toBe(false);
    const line = log.mock.calls.map((c) => JSON.parse(String(c[0]))).find((event) => event.event === 'server_version_check');
    expect(line.server_version).toBe(RC);
    expect(line.outcome).toBe('no-latest-version');
  });

  it('reads the anton version for the log via the uv-resolved tools dir, not the platform guess', async () => {
    installOnPypiChannel(RC);
    mockUv(RC);
    // The platform heuristic path is wrong on some layouts — only the dir uv
    // reports (mocked as /fake/uv/tools) holds the dist-infos here.
    delete process.env.UV_TOOL_DIR;
    vi.mocked(fs.readdirSync).mockImplementation(((p: string) =>
      (String(p).startsWith('/fake/uv/tools')
        ? [`cowork_server-${RC}.dist-info`, 'anton_agent-0.9.5.dist-info']
        : [])) as never);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await checkForServerUpdate();

    const line = log.mock.calls.map((c) => JSON.parse(String(c[0]))).find((event) => event.event === 'server_version_check');
    expect(line.agent_version).toBe('0.9.5');
  });

  it('checkForServerUpdate logs the on-stream verdict on a healthy prod install', async () => {
    installOnPypiChannel(STABLE);
    mockUv(STABLE);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const result = await checkForServerUpdate();

    expect(result.updateAvailable).toBe(false);
    const line = log.mock.calls.map((c) => JSON.parse(String(c[0]))).find((event) => event.event === 'server_version_check');
    expect(line.build_channel).toBe('prod');
    expect(line.outcome).toBe('on-stream');
  });

  it('never reinstalls a prod build already on a stable version, even with PyPI unreachable', async () => {
    installOnPypiChannel(STABLE, { pypiDown: true });
    const execCalls = mockUv(STABLE);

    await expect(maybeUpdateServer()).resolves.toEqual({ updated: false });

    expect(installCalls(execCalls)).toHaveLength(0);
  });

  it('boot repair re-pins the pre-release even on prod (the health-checked repair owns the downgrade)', async () => {
    // A bare-name downgrade here would have no health check and no rollback;
    // re-pin, boot, and let the health-checked update pass own the repair.
    installOnPypiChannel(RC);
    const execCalls = mockUv(RC);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    const installs = installCalls(execCalls);
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain(`cowork-server==${RC}`);
    expect(lockedServerInstallArgs).toHaveBeenCalledWith(expect.any(String), installs[0].slice(1));
  });

  it('boot repair on a staging-ring build still re-pins the installed pre-release', async () => {
    vi.mocked(buildKind).mockReturnValue('stable' as never);
    installOnPypiChannel(RC);
    const execCalls = mockUv(RC);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    const installs = installCalls(execCalls);
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain(`cowork-server==${RC}`);
    expect(lockedServerInstallArgs).toHaveBeenCalledWith(expect.any(String), installs[0].slice(1));
  });
});
