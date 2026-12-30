/*
 * Why the app stopped answering (the owner's dev app froze at 05:44 and was force-quit, with nothing in the log to say
 * which part hung). Every window's renderer that stops answering, answers again, or goes away is logged, by what it
 * shows; and a main thread held up for more than LAG_MS (a long synchronous call, a loop) is logged with how long.
 * One JSON line each, in the app log, like the server's.
 */

import type { App } from 'electron';

/** A main-thread stall this long or more is logged. */
export const LAG_MS = 1000;
const TICK_MS = 250;

type Log = (line: Record<string, unknown>) => void;
/** One JSON line in the app log (stdout). */
export const healthLog: Log = (fields) => {
  try { console.warn(JSON.stringify({ logged_at: new Date().toISOString(), logger: 'main.app-health', log_level: 'WARNING', ...fields })); } catch { /* never breaks the app */ }
};

type Contents = {
  id: number;
  getURL: () => string;
  on: (event: string, fn: (...args: unknown[]) => void) => unknown;
};
/** Which window a renderer is, without its address's query or anything personal: its page's file name. */
export function pageOf(url: string): string {
  try {
    const u = new URL(url);
    return (u.pathname.split('/').filter(Boolean).at(-1) || u.host || u.protocol).slice(0, 60);
  } catch {
    return 'unknown';
  }
}

/** Logs a renderer that stops answering, answers again, or goes away. */
export function watchContents(contents: Contents, log: Log = healthLog, now: () => number = Date.now): void {
  let since: number | null = null;
  const page = () => pageOf(contents.getURL());
  contents.on('unresponsive', () => { since = now(); log({ event: 'renderer_unresponsive', id: contents.id, page: page() }); });
  contents.on('responsive', () => {
    log({ event: 'renderer_responsive', id: contents.id, page: page(), ...(since !== null ? { stalled_ms: now() - since } : {}) });
    since = null;
  });
  contents.on('render-process-gone', (_e: unknown, details: unknown) => {
    const d = (details && typeof details === 'object' ? details : {}) as { reason?: unknown; exitCode?: unknown };
    log({ event: 'renderer_gone', id: contents.id, page: page(), reason: String(d.reason ?? ''), exit_code: typeof d.exitCode === 'number' ? d.exitCode : null });
  });
}

/** Every window the app makes, from now on. */
export function watchAllContents(app: Pick<App, 'on'>, log: Log = healthLog): void {
  app.on('web-contents-created', (_e, contents) => watchContents(contents as unknown as Contents, log));
}

/** Logs the main thread held up LAG_MS or more: a timer that should fire every TICK_MS, and how late it was. */
export function watchMainLag({ now = Date.now, every = setInterval, log = healthLog, lagMs = LAG_MS }: {
  now?: () => number; every?: (fn: () => void, ms: number) => unknown; log?: Log; lagMs?: number;
} = {}): unknown {
  let expected = now() + TICK_MS;
  const timer = every(() => {
    const t = now();
    const late = t - expected;
    if (late >= lagMs) log({ event: 'main_thread_stall', stalled_ms: Math.round(late) });
    expected = t + TICK_MS;
  }, TICK_MS);
  // Never what keeps the app alive.
  (timer as { unref?: () => void } | null)?.unref?.();
  return timer;
}
