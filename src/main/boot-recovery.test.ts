import { describe, expect, it, vi } from 'vitest';

vi.mock('../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

import { recoverFromFailedStart, type StartRecoveryDeps } from './boot-recovery';

/* A broken install's crash, which `repairServerInstall` reinstalls for. */
const BROKEN_INSTALL_LOG = "ModuleNotFoundError: No module named 'cowork_server'";

function makeDeps(overrides: Partial<StartRecoveryDeps> = {}): StartRecoveryDeps {
  return {
    startServer: vi.fn(async () => ({ ok: true, port: 4242 })),
    recreateVenvIfUnsupportedPython: vi.fn(async () => false),
    repairServerInstall: vi.fn(async () => true),
    recentServerLog: () => BROKEN_INSTALL_LOG,
    recordUpdatePhase: vi.fn(),
    ...overrides,
  };
}

describe('recoverFromFailedStart', () => {
  /* A start refused for the home or its uv ran nothing, and either recovery
   * would run uv against the very environment the start refused. */
  it('runs neither recovery, and starts nothing, after a start refused for the home or its uv', async () => {
    const deps = makeDeps();
    const refused = { ok: false, refused: true, reason: 'Cowork could not use the tool environment in /home/u/.cowork-dev/uv' };

    expect(await recoverFromFailedStart(refused, deps)).toBe(refused);

    expect(deps.recreateVenvIfUnsupportedPython).not.toHaveBeenCalled();
    expect(deps.repairServerInstall).not.toHaveBeenCalled();
    expect(deps.startServer).not.toHaveBeenCalled();
  });

  it('tries both recoveries after a start that failed and was not refused, and starts again after the repair', async () => {
    const deps = makeDeps();

    expect(await recoverFromFailedStart({ ok: false, reason: 'exited with code 1' }, deps)).toEqual({ ok: true, port: 4242 });

    expect(deps.recreateVenvIfUnsupportedPython).toHaveBeenCalledTimes(1);
    expect(deps.repairServerInstall).toHaveBeenCalledWith(BROKEN_INSTALL_LOG);
    expect(deps.startServer).toHaveBeenCalledTimes(1);
    expect(deps.recordUpdatePhase).toHaveBeenCalledWith({ channel: 'server', phase: 'repaired', trigger: 'boot', errorCode: 'broken-install' });
  });

  /* The recreate already ran a clean --force --reinstall, and a second one
   * right after it could leave the environment half written. */
  it('starts again once after a recreated environment, and runs no repair when that start fails too', async () => {
    const failedAgain = { ok: false, reason: 'exited with code 1' };
    const deps = makeDeps({
      recreateVenvIfUnsupportedPython: vi.fn(async () => true),
      startServer: vi.fn(async () => failedAgain),
    });

    expect(await recoverFromFailedStart({ ok: false, reason: 'exited with code 1' }, deps)).toBe(failedAgain);

    expect(deps.startServer).toHaveBeenCalledTimes(1);
    expect(deps.repairServerInstall).not.toHaveBeenCalled();
    expect(deps.recordUpdatePhase).toHaveBeenCalledTimes(1);
    expect(deps.recordUpdatePhase).toHaveBeenCalledWith({ channel: 'server', phase: 'repaired', trigger: 'boot', errorCode: 'unsupported-python' });
  });

  it('runs nothing after a start that succeeded', async () => {
    const deps = makeDeps();
    const started = { ok: true, port: 4242 };

    expect(await recoverFromFailedStart(started, deps)).toBe(started);

    expect(deps.recreateVenvIfUnsupportedPython).not.toHaveBeenCalled();
    expect(deps.repairServerInstall).not.toHaveBeenCalled();
  });
});
