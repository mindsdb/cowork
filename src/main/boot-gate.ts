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

/** A failed server boot may need the very update that repairs it. The setup
 *  path releases both gates itself in runBootAuth, and polling starts once
 *  setup has installed the server. */
export async function startUpdatesAfterBoot(deps: {
  bootServer: () => Promise<'installed' | 'not-installed'>;
  resolveBootServer: () => void;
  startUpdates: (options: { atLaunch: boolean }) => void;
  /** Registers what to run when setup finishes installing the server. */
  onSetupInstalled: (start: () => void) => void;
  bootUpdateDone: () => void;
}): Promise<void> {
  try {
    if (await deps.bootServer() === 'not-installed') {
      deps.onSetupInstalled(() => startUpdates(deps, false));
      return;
    }
  } catch (err) {
    diagnostic("main.app", "ERROR", "server_check_and_start_failed", '[server] check-and-start failed:', err);
    deps.resolveBootServer();
  }

  startUpdates(deps, true);
}

function startUpdates(
  deps: { startUpdates: (options: { atLaunch: boolean }) => void; bootUpdateDone: () => void },
  atLaunch: boolean,
): void {
  // Only a successfully started poll can release the gate on completion.
  try {
    deps.startUpdates({ atLaunch });
  } catch (err) {
    deps.bootUpdateDone();
    diagnostic("main.app", "ERROR", "updater_start_failed", '[updater] failed to start:', err);
  }
}
