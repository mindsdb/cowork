import { diagnostic } from '../shared/diagnostics';
import type { UpdatePhaseRecord } from '../shared/update-journal-types';
import type { StartServerResult } from './server-process';

/** What boot's recovery from a failed start runs. app.ts passes the real
 *  ones: `startServer` (server-process.ts), `recreateVenvIfUnsupportedPython`
 *  and `repairServerInstall` (server-updater.ts), the failed server's stderr
 *  (`getServerDiagnostics().recentLog`) and `recordUpdatePhase`
 *  (update-journal.ts). */
export interface StartRecoveryDeps {
  startServer: () => Promise<StartServerResult>;
  recreateVenvIfUnsupportedPython: () => Promise<boolean>;
  repairServerInstall: (failureLog?: string) => Promise<boolean>;
  recentServerLog: () => string;
  recordUpdatePhase: (record: UpdatePhaseRecord) => void;
}

/**
 * Boot's recovery from a sidecar start that failed, and the result of the
 * last start it made, or `result` itself when it made none. A start refused
 * for the home or its uv (`StartServerResult.refused`) ran nothing, and the
 * recovery below would run uv against the very environment it refused, so it
 * runs nothing then.
 */
export async function recoverFromFailedStart(result: StartServerResult, deps: StartRecoveryDeps): Promise<StartServerResult> {
  if (result.ok || result.refused) return result;
  /* The server is installed but won't boot. Two self-heal paths, tried in
   * order; each rebuilds the venv with a clean --force --reinstall on the
   * source it was installed from, then we retry start once. */
  diagnostic("main.app", "ERROR", "server_start_failed_attempting_recovery", `[server] start failed (${result.reason}); attempting recovery`);

  /* 1. Venv stranded on an unsupported Python (a pre-3.12 install an
   *    in-place update loaded newer 3.12+ code into), which crashes at
   *    import time. Recreating it re-selects a supported interpreter. */
  let last = result;
  const recreated = await deps.recreateVenvIfUnsupportedPython();
  if (recreated) {
    diagnostic("main.app", "INFO", "server_recreated_venv_on_a_supported_python_retrying_start", '[server] recreated venv on a supported Python; retrying start');
    deps.recordUpdatePhase({ channel: 'server', phase: 'repaired', trigger: 'boot', errorCode: 'unsupported-python' });
    last = await deps.startServer();
  }

  /* 2. Venv on a supported Python but still dead: a corrupt or partially
   *    written environment (e.g. an interrupted upgrade left a dependency
   *    as a bare namespace package that ImportErrors at startup). A clean
   *    reinstall repairs it. Gated on the crash signature: repairServerInstall
   *    only reinstalls when the captured stderr looks like a broken install,
   *    so a migration/port/config failure never triggers a pointless (and
   *    potentially env-corrupting) reinstall. Skip when we just recreated:
   *    that already did a --force --reinstall. */
  const failureLog = deps.recentServerLog();
  if (!last.ok && !recreated && await deps.repairServerInstall(failureLog)) {
    diagnostic("main.app", "INFO", "server_repaired_the_server_environment_retrying_start", '[server] repaired the server environment; retrying start');
    deps.recordUpdatePhase({ channel: 'server', phase: 'repaired', trigger: 'boot', errorCode: 'broken-install' });
    last = await deps.startServer();
  }
  return last;
}
