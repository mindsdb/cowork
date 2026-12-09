/*
 * Starts the sidecar again when it dies on its own while hosted agents run.
 * The agents' claude processes keep running, and the new sidecar's started
 * hook registers their tokens again. app.ts hands the returned function to
 * server-process.ts's exit hook, which calls it only for the current child's
 * unexpected exit.
 *
 * At most SIDECAR_RESTARTS_PER_WINDOW starts within SIDECAR_RESTART_WINDOW_MS,
 * each after the next delay in SIDECAR_RESTART_DELAYS_MS. A start that fails
 * counts as one and schedules the next while the bound allows.
 */

import { diagnostic } from '../../shared/diagnostics';

export const SIDECAR_RESTART_DELAYS_MS = [1_000, 5_000, 15_000] as const;
export const SIDECAR_RESTARTS_PER_WINDOW = SIDECAR_RESTART_DELAYS_MS.length;
export const SIDECAR_RESTART_WINDOW_MS = 5 * 60_000;
const LOGGER = 'main.factory.sidecar-restart';

export interface SidecarRestartDeps {
  /* The app is quitting, or its quit drain runs. */
  readonly quitting: () => boolean;
  readonly agentsRunning: () => boolean;
  readonly starting: () => boolean;
  readonly running: () => boolean;
  readonly start: () => Promise<{ readonly ok: boolean }>;
  readonly now?: () => number;
}

export function restartSidecarForAgents(deps: SidecarRestartDeps): () => void {
  const now = deps.now ?? Date.now;
  const restarts: number[] = [];
  let scheduled = false;

  const wanted = () => !deps.quitting() && deps.agentsRunning() && !deps.starting();

  async function restart(): Promise<void> {
    scheduled = false;
    if (!wanted() || deps.running()) return;
    restarts.push(now());
    diagnostic(LOGGER, 'INFO', 'factory_sidecar_restarting', { attempt: restarts.length });
    let ok = false;
    try {
      ok = (await deps.start()).ok;
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_sidecar_restart_threw', error);
    }
    if (!ok) exited();
  }

  function exited(): void {
    if (scheduled || !wanted()) return;
    const since = now() - SIDECAR_RESTART_WINDOW_MS;
    while (restarts.length > 0 && restarts[0] <= since) restarts.shift();
    if (restarts.length >= SIDECAR_RESTARTS_PER_WINDOW) {
      diagnostic(LOGGER, 'WARNING', 'factory_sidecar_restart_limit_reached', { restarts: restarts.length, window_ms: SIDECAR_RESTART_WINDOW_MS });
      return;
    }
    scheduled = true;
    const timer = setTimeout(() => { void restart(); }, SIDECAR_RESTART_DELAYS_MS[restarts.length]);
    timer.unref?.();
  }

  return exited;
}
