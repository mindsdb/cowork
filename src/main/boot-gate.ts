import { diagnostic } from '../shared/diagnostics';

// Boot-update gate (ENG-749). The renderer holds the loading screen until the
// boot sequence settles — the sidecar start decision plus the boot-time update
// poll — so a boot update that restarts the sidecar can't first flash the chat
// UI in a server-down "Connect a provider" state.

/**
 * Resolve once every boot barrier has settled — success or failure. Deliberately
 * has no wall-clock deadline: it tracks the poll's real completion, which is
 * bounded because every operation the poll runs has its own absolute timeout. A
 * rejected barrier is absorbed so a failed boot still releases the gate.
 */
export function awaitBootSettled(barriers: Array<Promise<unknown>>): Promise<void> {
  return Promise.allSettled(barriers).then(() => undefined);
}

/** A failed server boot may need the very update that repairs it. Only the
 *  setup path skips polling and releases both gates itself in runBootAuth. */
export async function startUpdatesAfterBoot(deps: {
  bootServer: () => Promise<'installed' | 'not-installed'>;
  resolveBootServer: () => void;
  startUpdates: () => void;
  bootUpdateDone: () => void;
}): Promise<void> {
  try {
    if (await deps.bootServer() === 'not-installed') return;
  } catch (err) {
    diagnostic("main.app", "ERROR", "server_check_and_start_failed", '[server] check-and-start failed:', err);
    deps.resolveBootServer();
  }

  // Only a successfully started poll can release the gate on completion.
  try {
    deps.startUpdates();
  } catch (err) {
    deps.bootUpdateDone();
    diagnostic("main.app", "ERROR", "updater_start_failed", '[updater] failed to start:', err);
  }
}
