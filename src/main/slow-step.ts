import { diagnostic } from '../shared/diagnostics';

/** A step this long is worth a line in the log: nobody waits it out unnoticed. */
export const SLOW_STEP_MS = 5000;

/**
 * Run `step`, and log `event` with how long it took when it was slow, however
 * it ended. Sign-in runs several waits back to back behind one spinner, each
 * with a long limit, so a slow one is otherwise impossible to tell from the
 * rest in a report.
 */
export async function logIfSlow<T>(
  event: string,
  step: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const started = now();
  try {
    return await step();
  } finally {
    const duration_ms = Math.round(now() - started);
    if (duration_ms >= SLOW_STEP_MS) diagnostic('main.slow-step', 'WARNING', event, { duration_ms });
  }
}
