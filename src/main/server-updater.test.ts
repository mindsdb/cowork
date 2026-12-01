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
  // Pass-through: the real one gates startServer during a reinstall; here we
  // just run the wrapped fn so runUv still invokes execFile.
  withServerMaintenance: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  forgetServerCapability: vi.fn(),
}));
// buildKind reaches electron's `app`; stub it so the PyPI stream gate resolves
// without a packaged app (mirrors server-source.test.ts). The home holds the
// package cache the updater's uv installs read.
const COWORK_HOME = vi.hoisted(() => '/home/example/.cowork');
vi.mock('./cowork-home', () => ({ buildKind: vi.fn(() => 'prod'), coworkHome: vi.fn(() => COWORK_HOME) }));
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
/* fs is mocked, so the private interpreters' folder is stood in for: the
 * folder it makes and the refusals it may raise are tool-environment.test.ts's. */
const PRIVATE_PYTHON = vi.hoisted(() => '/home/example/.local/share/uv/.cowork-python');
vi.mock('./tool-environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./tool-environment')>()),
  makePrivateInterpretersDir: vi.fn(async () => PRIVATE_PYTHON),
}));

import { forgetServerCapability, startServer, stopServer, isServerRunning } from './server-process';
import { buildKind } from './cowork-home';
import { authHeader } from './server-auth';
import { lockedServerInstallArgs } from './server-release-install';
import {
  maybeUpdateServer,
  repairServerInstall,
  checkForServerUpdate,
  recreateVenvIfUnsupportedPython,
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
      /* Every update, repair and rollback reads uv's package cache in the
       * home, never the one every channel and the user's own projects share. */
      if (process.platform !== 'win32') {
        expect((call[2] as { env?: NodeJS.ProcessEnv } | undefined)?.env?.UV_CACHE_DIR).toBe(`${COWORK_HOME}/uv/cache`);
      }
      /* And each builds the environment on an interpreter in Cowork's own
       * folder, never one in uv's shared folder, and links none into ~/.local/bin. */
      const env = (call[2] as { env?: NodeJS.ProcessEnv } | undefined)?.env;
      expect([env?.UV_PYTHON_PREFERENCE, env?.UV_PYTHON_INSTALL_BIN, env?.UV_PYTHON_INSTALL_DIR]).toEqual(['only-managed', '0', process.platform === 'win32' ? undefined : PRIVATE_PYTHON]);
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
    { channel: 'pypi', wasRunning: true },
    { channel: 'pypi', wasRunning: false },
    { channel: 'git', wasRunning: true },
    { channel: 'git', wasRunning: false },
  ])('preserves the prior running state after CA export fails ($channel, running: $wasRunning)', async ({ channel, wasRunning }) => {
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
    vi.mocked(lockedServerInstallArgs).mockImplementationOnce(() => {
      throw Object.assign(new Error('CA export denied'), { code: 'EACCES' });
    });

    const result = await maybeUpdateServer();

    expect(result).toMatchObject({ updated: false, error: 'CA export denied' });
    expect(result.outcome).toBeUndefined();
    expect(lockedServerInstallArgs).toHaveBeenCalledOnce();
    expect(vi.mocked(cp.execFile).mock.calls.filter(([, args]) => Array.isArray(args) && args[0] === 'tool' && args[1] === 'install')).toHaveLength(0);
    expect(stopServer).toHaveBeenCalledTimes(Number(wasRunning));
    expect(startServer).toHaveBeenCalledTimes(Number(wasRunning));
    expect(forgetServerCapability).not.toHaveBeenCalled();
    if (wasRunning) {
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
    // The umask each uv install starts under, which the child keeps.
    const installUmasks: number[] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      opts: { env?: NodeJS.ProcessEnv },
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      if (cmd !== 'git' && args[0] === 'tool' && args[1] === 'install') {
        installEnvs.push(opts?.env);
        const umask = process.umask(0);
        process.umask(umask);
        installUmasks.push(umask);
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

    // What uv writes for the sidecar, outside the home for prod, is the user's alone.
    if (process.platform !== 'win32') expect(installUmasks).toEqual([0o077, 0o077]);
    // And the package cache it installs from sits in the home, for the update and the rollback alike.
    if (process.platform !== 'win32') expect(installEnvs.map((env) => env?.UV_CACHE_DIR)).toEqual([`${COWORK_HOME}/uv/cache`, `${COWORK_HOME}/uv/cache`]);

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

  it.skipIf(process.platform === 'win32')('runs no install, and reports the refusal, when the private interpreters’ folder is refused', async () => {
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);
    const { makePrivateInterpretersDir } = await import('./tool-environment');
    const { PrivateFolderError } = await import('./private-files');
    vi.mocked(makePrivateInterpretersDir).mockRejectedValueOnce(new PrivateFolderError('another-owner', PRIVATE_PYTHON));
    const execCalls: string[][] = [];
    vi.mocked(cp.execFile).mockImplementation(((
      cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      execCalls.push([cmd, ...args]);
      cb(null, args[0] === 'tool' && args[1] === 'dir' ? '/fake/uv/tools\n' : '', '');
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(false);

    expect(execCalls.filter((c) => c[1] === 'tool' && c[2] === 'install')).toEqual([]);
    expect(forgetServerCapability).not.toHaveBeenCalled();
  });

  /* A launch from a shell with an active virtual or conda environment
   * inherits it, and uv takes an active environment before
   * UV_PYTHON_PREFERENCE and UV_PYTHON_INSTALL_DIR, so the release
   * installer's `uv run` would run on that environment's interpreter. */
  it.skipIf(process.platform === 'win32')('gives uv no active virtual or conda environment for a repair when Cowork was launched from one', async () => {
    vi.stubEnv('VIRTUAL_ENV', '/home/example/project/.venv');
    vi.stubEnv('CONDA_PREFIX', '/home/example/miniconda3/envs/work');
    process.env.UV_TOOL_DIR = '/fake/uv/tools';
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readdirSync).mockReturnValue([] as never);
    vi.mocked(cp.execFile).mockImplementation(((
      _cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      cb(null, args[0] === 'tool' && args[1] === 'dir' ? '/fake/uv/tools\n' : '', '');
      return {} as never;
    }) as never);

    await expect(repairServerInstall(BROKEN)).resolves.toBe(true);

    const install = vi.mocked(cp.execFile).mock.calls.find((call) => {
      const args = call[1];
      return Array.isArray(args) && args[0] === 'tool' && args[1] === 'install';
    });
    const env = (install?.[2] as { env?: NodeJS.ProcessEnv } | undefined)?.env;
    expect(env?.UV_PYTHON_INSTALL_DIR).toBe(PRIVATE_PYTHON);
    expect(env?.VIRTUAL_ENV).toBeUndefined();
    expect(env?.CONDA_PREFIX).toBeUndefined();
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
    vi.mocked(fs.readFileSync).mockImplementation(((_p: string) =>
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
