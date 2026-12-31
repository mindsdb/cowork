/* The wait the sidecar's start, the install check and the OTA UI cache make
 * for the current home's one-time pass.
 *
 * Its own module, so that `server-process`, `installer` and `ui-updater` can
 * wait on it without importing `cowork-home`, which their tests replace whole.
 * `makeHomesPrivateAtBoot` in cowork-home.ts sets it. */

import { diagnostic } from '../shared/diagnostics';

/** The longest the start waits for a pass. A pass that blocks, as an lstat on
 *  a dead NFS or FUSE mount inside the home can, never writes its marker, so
 *  without a limit every launch would hold the sidecar, and a stop or a quit
 *  behind it, for good. A normal pass takes seconds; one that runs past this
 *  goes on in the background, and runs again next launch if it never ends. */
export const HOME_PASS_WAIT_LIMIT_MS = 3 * 60_000;

let homePass: Promise<void> = Promise.resolve();
let held = false;

/** Hold the sidecar's start, the install check and the OTA UI cache until
 *  `pass` settles, or for `HOME_PASS_WAIT_LIMIT_MS`, whichever comes first.
 *  The boot step sets it on macOS and Linux on a launch whose home holds no
 *  pass marker, for that pass, and on Windows while a home outside the
 *  profile gets its list and its walk. `pass` must never reject. */
export function holdForHomePass(pass: Promise<void>, limitMs = HOME_PASS_WAIT_LIMIT_MS): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      diagnostic('main.home-pass-gate', 'WARNING', 'home_pass_gate_let_the_start_go_on_before_the_home_pass_finished', '[home-pass-gate] the home’s one-time pass ran past its wait; the start goes on while it runs');
      resolve();
    }, limitMs);
    timer.unref?.();
  });
  const gate = Promise.race([pass, limit]).finally(() => {
    clearTimeout(timer);
    if (homePass === gate) held = false;
  });
  held = true;
  homePass = gate;
}

/** Resolves once what `holdForHomePass` holds for has run, the current home's
 *  one-time pass on a launch that found no marker, or once its wait ran out.
 *  Never rejects. A pass that could not finish resolves it too: it logs, and
 *  runs again next launch. What the pass or the Windows walk refused is
 *  `startRefusalOfHome` in private-files.ts (and `refusalOfHome` for a Windows
 *  home another account owns), and the sidecar's start also waits for the
 *  pass's or the walk's verdict on the home's `uv` there
 *  (`toolEnvironmentRefusal`). */
export function untilHomePassFinishes(): Promise<void> {
  return homePass;
}

/** Whether `untilHomePassFinishes` has yet to resolve, for a caller that must
 *  decide at once, as the window's load does. */
export function homePassIsHeld(): boolean {
  return held;
}
