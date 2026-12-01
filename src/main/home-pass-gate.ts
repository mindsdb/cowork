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
 *  The boot step sets it on a launch whose home holds no pass marker, for that
 *  pass and the check of the tool environment outside the home after it; on
 *  any other launch on macOS and Linux for that check alone, which returns at
 *  once when its own marker counts; and on Windows while a home outside the
 *  profile gets its list and its walk. The optional tool check must finish
 *  successfully even when the preceding home walk reaches its time limit. */
export function holdForHomePass(pass: Promise<void> | undefined, limitMs = HOME_PASS_WAIT_LIMIT_MS, checkTools?: () => Promise<void>): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let walk = Promise.resolve();
  if (pass !== undefined) {
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        diagnostic('main.home-pass-gate', 'WARNING', 'home_pass_gate_let_the_start_go_on_before_the_home_pass_finished', '[home-pass-gate] the home’s one-time pass ran past its wait; the start goes on while it runs');
        resolve();
      }, limitMs);
      timer.unref?.();
    });
    walk = Promise.race([pass, limit]);
  }
  const checked = checkTools === undefined ? walk : walk.then(() => {
    clearTimeout(timer);
    return checkTools();
  });
  const gate = checked.finally(() => {
    clearTimeout(timer);
    if (homePass === gate) held = false;
  });
  held = true;
  homePass = gate;
  // Boot installs the gate before there is a consumer. Later waiters receive
  // the original rejection even when the check fails before the window opens.
  void gate.catch(() => {});
}

/** Resolves once what `holdForHomePass` holds for has run, the current home's
 *  one-time pass on a launch that found no marker and the tool environment
 *  check. A tool-check failure rejects. A home pass that could not finish logs and
 *  runs again next launch. What the pass refused is `refusalOfHome` in
 *  private-files.ts. */
export function untilHomePassFinishes(): Promise<void> {
  return homePass;
}

/** Whether `untilHomePassFinishes` has yet to resolve, for a caller that must
 *  decide at once, as the window's load does. */
export function homePassIsHeld(): boolean {
  return held;
}
