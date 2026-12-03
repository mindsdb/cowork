/* One Cowork per userData folder: what app.ts does when Electron's
   single-instance lock is refused, and how the first process answers a second
   launch. Kept apart from app.ts so it can be tested without its boot. */

import * as fs from 'fs';
import * as path from 'path';

/** Why the lock was refused: another Cowork holds it, or this process can't
 *  write the userData folder the lock lives in. Electron answers both with
 *  false. */
export type LockRefusal = 'held' | 'unwritable';

export function whyLockRefused(userData: string): LockRefusal {
  const probe = path.join(userData, `.single-instance-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
    return 'held';
  } catch {
    return 'unwritable';
  }
}

/** What the first window looks like to a second launch. */
export interface FirstWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface SecondLaunchDeps {
  /** Whether this process is draining its server to quit. */
  quitting(): boolean;
  /** Whether a shell update is staged, which installs as the app exits. */
  shellUpdateStaged(): boolean;
  /** Start a new app process once this one has quit (app.relaunch). */
  relaunch(): void;
  window(): FirstWindow | null;
  /** Show the window again if a close hid it; true when it did. */
  reopenHidden(): boolean;
  /** Bring the window to the front. */
  focus(): void;
}

/**
 * The `second-instance` handler. During the quit drain no window may be left
 * (Windows and Linux quit with the last window) and this process is about to
 * exit, so the app relaunches once it has quit: once, and not while a shell
 * update is staged. Otherwise the first window comes forward by the Dock's
 * rule: a window that closing hid comes back, and one that has not shown yet
 * is left to show itself once it has painted (ready-to-show).
 */
export function secondLaunchHandler(deps: SecondLaunchDeps): () => void {
  let relaunchQueued = false;
  return () => {
    if (deps.quitting()) {
      if (!relaunchQueued && !deps.shellUpdateStaged()) {
        relaunchQueued = true;
        deps.relaunch();
      }
      return;
    }
    const win = deps.window();
    if (!win || win.isDestroyed()) return;
    if (!deps.reopenHidden() && !win.isVisible() && !win.isMinimized()) return;
    deps.focus();
  };
}
