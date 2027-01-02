import { diagnostic } from '../shared/diagnostics';

// Ctrl-C under `npm run dev` delivers SIGINT to Electron main several times at
// once: from the terminal's process group, from electron's cli.js wrapper, and
// from concurrently's tree-kill. Electron's own handler allows one graceful
// shutdown and then falls back to the default action, so the second signal
// killed main mid-drain and orphaned the sidecar, which runs in its own process
// group and never sees the Ctrl-C.
//
// Route termination signals through the normal quit (and so the before-quit
// server drain) exactly once, and swallow repeats.
//
// Register only once the app is ready. Electron installs its native signal
// handlers during startup, after app.ts's top level runs, and they replace any
// handler installed before them. Registered at the top level, ours never ran
// and a repeat signal still killed main mid-drain.
export const QUIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

let signalled = false;

/* Whether a termination signal started the quit. The quit dialog reads it in
   before-quit: a signal comes from a terminal or the system, not the window,
   so that quit goes ahead without asking. */
export function quitSignalled(): boolean {
  return signalled;
}

/* Tests install the handlers more than once in one process. */
export function resetQuitSignalsForTests(): void {
  signalled = false;
}

export async function installQuitSignalHandlers(
  app: { whenReady: () => Promise<unknown>; quit: () => void },
  proc: Pick<NodeJS.Process, 'on'> = process,
): Promise<void> {
  await app.whenReady();
  for (const signal of QUIT_SIGNALS) {
    proc.on(signal, () => {
      if (signalled) return;
      signalled = true;
      diagnostic('main.quit-signals', 'INFO', 'quit_signal_received', { exit_signal: signal });
      app.quit();
    });
  }
}

/* Chromium's switch that stops it from ending the app when the graphics
   process can't start again. Chromium reads it at each failure. */
const KEEP_WITHOUT_GPU = 'disable-gpu-process-crash-limit';
export const SESSION_END_WAIT_MS = 2_000;

/* A Linux logout signals every process of the app at once. The process that
   starts Chromium's helpers ends first, so the graphics process can't start
   again, and after three tries Chromium ends the app with a crash report,
   often before the signal above is read. The first failed start turns that
   limit off. When no signal follows, the limit comes back, so a graphics
   failure outside a logout ends as it does without this. */
export function keepAppThroughSessionEnd(
  app: {
    on: (event: 'child-process-gone', listener: (event: unknown, details: { type: string; reason: string }) => void) => unknown;
    commandLine: { hasSwitch: (name: string) => boolean; appendSwitch: (name: string) => void; removeSwitch: (name: string) => void };
  },
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'linux' || app.commandLine.hasSwitch(KEEP_WITHOUT_GPU)) return;
  let held = false;
  app.on('child-process-gone', (_event, details) => {
    if (held || details.type !== 'GPU' || details.reason !== 'launch-failed') return;
    held = true;
    app.commandLine.appendSwitch(KEEP_WITHOUT_GPU);
    setTimeout(() => {
      if (signalled) return;
      held = false;
      app.commandLine.removeSwitch(KEEP_WITHOUT_GPU);
    }, SESSION_END_WAIT_MS);
  });
}
