import { BrowserWindow, ipcMain } from 'electron';
import type { FactoryAccountState } from '../../shared/factory-account';
import { diagnostic } from '../../shared/diagnostics';
import { IPC } from '../../shared/ipc-channels';
import { factoryEditScope, type FactoryEditScope } from '../server-process';
import { factorySessionAccountChangesAt } from '../token-store';

/*
 * The window's Factory account state. It follows the account desktop main
 * uses for Factory, not the window's MindsHub sign-in flag: a refresh that
 * fails at launch leaves the window signed out while the stored refresh
 * token still names the account, the sidecar still holds that owner, and
 * Factory still works.
 *
 * The state needs no running sidecar. canEditFactoryStore also asks that
 * the sidecar serves the scope, which is false whenever it is stopped or
 * starting, so a restart would read as a sign-out. The footer says the
 * sidecar is down on its own.
 */

/* Signed in while main names a Factory account for the store the session
   resolves to (factoryEditScope). */
export function factoryAccountState(scope: FactoryEditScope | null): FactoryAccountState {
  return scope ? 'signed_in' : 'signed_out';
}

/* The state now. The scope reads the account record and the session's
   tokens, both of which can change with no window open. */
export function currentFactoryAccountState(): FactoryAccountState {
  return factoryAccountState(factoryEditScope());
}

/* setTimeout runs a longer delay at once. A later lapse waits in steps of
   this, each push scheduling the next. */
const MAX_TIMER_MS = 2 ** 31 - 1;

let lapseTimer: ReturnType<typeof setTimeout> | null = null;

/* The session's tokens can lapse with no auth transition: an access token
   that alone names the account just expires. So each push replaces the
   timer with one for the moment the session's account can next change
   (token-store's factorySessionAccountChangesAt), which pushes again. */
function pushAgainWhenSessionLapses(): void {
  if (lapseTimer !== null) clearTimeout(lapseTimer);
  lapseTimer = null;
  const changesAt = factorySessionAccountChangesAt();
  if (changesAt === null) return;
  lapseTimer = setTimeout(pushFactoryAccountState, Math.min(Math.max(changesAt - Date.now(), 0), MAX_TIMER_MS));
  lapseTimer.unref?.();
}

/* Sends the state to every window, changed or not; the window drops a
   value it already holds. app.ts calls it after each auth transition
   (token-store's setAuthChangedListener), each sidecar state change and
   each wake from sleep, and it calls itself when the session's tokens
   lapse. A timer's clock stops while the machine sleeps, so the wake's push
   reads the lapse by the wall clock and arms the next timer from now. */
export function pushFactoryAccountState(): void {
  pushAgainWhenSessionLapses();
  let state: FactoryAccountState;
  try {
    state = currentFactoryAccountState();
  } catch (error) {
    diagnostic('main.factory.account-state', 'WARNING', 'factory_account_state_unreadable', error);
    return;
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    try { window.webContents.send(IPC.FACTORY_ACCOUNT_CHANGED, state); } catch { /* closing */ }
  }
}

/* The window reads the state on mount, since a push can come before it subscribes. */
export function registerFactoryAccountIpc(): void {
  ipcMain.handle(IPC.FACTORY_ACCOUNT_STATE_GET, () => currentFactoryAccountState());
}
