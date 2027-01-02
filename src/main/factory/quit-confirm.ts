/*
 * The question before a quit while hosted agents run. app.ts calls
 * `intercept` as the first statement of its before-quit handler, and when
 * the window closes where that quits the app (window-close.ts): when it
 * answers true the quit waits, main pushes the agents to the window, and the
 * window's QuitConfirmHost says it drew the dialog, then answers Quit or
 * Cancel. Quit quits; Cancel leaves the app exactly as it was, because the
 * handler returned before it set its quitting flag or started the drain.
 * Once the window says it drew the dialog, the quit waits for the answer
 * however long the user reads. A window that doesn't say so within the
 * timeout has drawn none, and the quit goes ahead; a crashed window's quit
 * goes ahead at once. Another quit while the ask waits pushes it again, so a
 * window that reloaded draws it again. Once the ask is over, main withdraws
 * it, so a dialog the timeout left drawn closes. A quit that a signal or a
 * system restart, shutdown or logout started goes ahead without asking,
 * since it does not come from the window.
 * A system's quit counts as one only within SYSTEM_SHUTDOWN_QUIT_WINDOW_MS
 * of its 'shutdown', so a restart or logout another app cancels does not
 * silence every later question.
 *
 * Every dependency is injected, so the tests need neither Electron's app nor
 * the launcher.
 */

import { randomUUID } from 'node:crypto';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';

import { diagnostic } from '../../shared/diagnostics';
import type { QuitAsk, QuitAskAgents } from '../../shared/factory-launch';
import { IPC } from '../../shared/ipc-channels';
import { fromMainWindowTopFrame } from './sender-frame';

/* How long a pushed ask waits for the window to say it drew the dialog
   before the quit goes ahead: a window with no dialog mounted never says so. */
export const QUIT_ASK_TIMEOUT_MS = 10_000;
/* How long after the system's 'shutdown' a quit counts as the system's. */
export const SYSTEM_SHUTDOWN_QUIT_WINDOW_MS = 60_000;
const LOGGER = 'main.factory.quit-confirm';

export interface QuitConfirmDeps {
  readonly ipc: Pick<IpcMain, 'handle'>;
  readonly window: () => BrowserWindow | null;
  /* app.ts's quitting flag is set, or its quit drain runs or is done. */
  readonly quitting: () => boolean;
  /* A termination signal started the quit (quit-signals.ts). */
  readonly signalled: () => boolean;
  /* A shell update install is quitting the app. */
  readonly installing: () => boolean;
  readonly agentsRunning: () => boolean;
  readonly askAgents: () => Promise<QuitAskAgents>;
  /* Restores, shows and focuses the main window, so a window hidden by a
     macOS close asks where the user can see it. */
  readonly show: () => void;
  readonly quit: () => void;
  readonly newId?: () => string;
  readonly timeoutMs?: number;
  /* A clock that never steps back, in ms: performance.now unless a test sets it. */
  readonly now?: () => number;
}

export interface QuitConfirm {
  /* True when the quit, or the window's close, waits for the answer:
     before-quit returns at once. */
  intercept(event: Pick<Electron.Event, 'preventDefault'>): boolean;
  /* The system is restarting, shutting down or logging out: app.ts calls it
     from Electron's powerMonitor 'shutdown'. */
  systemShuttingDown(): void;
}

interface PendingAsk {
  readonly id: string;
  /* The window drew the dialog: the quit waits for its answer. */
  readonly shown: () => void;
  readonly answer: (quit: boolean) => void;
  /* Pushes the ask to the window again, and waits again for it to say it
     drew the dialog. */
  readonly push: () => void;
}

export function createQuitConfirm(deps: QuitConfirmDeps): QuitConfirm {
  const timeoutMs = deps.timeoutMs ?? QUIT_ASK_TIMEOUT_MS;
  const newId = deps.newId ?? randomUUID;
  const now = deps.now ?? (() => performance.now());
  let confirmed = false;
  let shutdownAt: number | null = null;
  /* Set from the moment the quit waits until it is answered, so a second
     quit in that time waits on the same question. */
  let asking = false;
  let pending: PendingAsk | null = null;

  deps.ipc.handle(IPC.FACTORY_QUIT_ASK_SHOWN, (event: IpcMainInvokeEvent, id: unknown) => {
    if (!pending || id !== pending.id) return;
    if (!fromMainWindowTopFrame(event, deps.window())) return;
    pending.shown();
  });
  deps.ipc.handle(IPC.FACTORY_QUIT_ANSWER, (event: IpcMainInvokeEvent, id: unknown, quit: unknown) => {
    if (!pending || id !== pending.id || typeof quit !== 'boolean') return;
    if (!fromMainWindowTopFrame(event, deps.window())) return;
    pending.answer(quit);
  });

  /* The main window while it can draw the dialog: not destroyed or crashed. */
  function drawingWindow(): BrowserWindow | null {
    const window = deps.window();
    return window && !window.isDestroyed() && !window.webContents.isCrashed() ? window : null;
  }

  function goAhead(): void {
    confirmed = true;
    deps.quit();
  }

  async function ask(): Promise<void> {
    deps.show();
    let listed: QuitAskAgents;
    try {
      listed = await deps.askAgents();
    } catch (error) {
      /* The dialog has nothing to name. The agents come back at the next
         open either way, so the quit goes ahead. */
      diagnostic(LOGGER, 'WARNING', 'factory_quit_ask_agents_unreadable', error);
      return goAhead();
    }
    if ((listed.agents.length === 0 && listed.stoppedCount === 0) || !drawingWindow()) return goAhead();

    const question: QuitAsk = { id: newId(), agents: listed.agents, stoppedCount: listed.stoppedCount, kept: listed.kept };
    const quit = await new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const push = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          diagnostic(LOGGER, 'INFO', 'factory_quit_ask_not_shown', { timeout_ms: timeoutMs });
          resolve(true);
        }, timeoutMs);
        drawingWindow()?.webContents.send(IPC.FACTORY_QUIT_ASK, question);
      };
      pending = {
        id: question.id,
        shown: () => { clearTimeout(timer); },
        answer: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
        push,
      };
      push();
    });
    pending = null;
    /* The dialog goes whichever way the ask ended: after the timeout it is
       still drawn, with a Cancel nothing hears. */
    drawingWindow()?.webContents.send(IPC.FACTORY_QUIT_ASK_CLOSED, question.id);
    if (quit) goAhead();
  }

  function systemQuit(): boolean {
    return shutdownAt !== null && now() - shutdownAt < SYSTEM_SHUTDOWN_QUIT_WINDOW_MS;
  }

  return {
    intercept(event) {
      if (confirmed || deps.quitting() || deps.signalled() || systemQuit() || deps.installing()) return false;
      if (asking) {
        /* The question waits where the user can see it, even when a macOS
           close hid the window after it was asked, and is pushed again for
           a window that reloaded since. A window that is gone or crashed
           can't answer, so the quit goes ahead. */
        event.preventDefault();
        deps.show();
        if (drawingWindow()) pending?.push();
        else pending?.answer(true);
        return true;
      }
      if (!deps.agentsRunning()) return false;
      const window = deps.window();
      if (!window || window.isDestroyed()) return false;
      event.preventDefault();
      asking = true;
      void ask()
        .catch((error: unknown) => {
          diagnostic(LOGGER, 'ERROR', 'factory_quit_ask_failed', error);
          goAhead();
        })
        .finally(() => { asking = false; });
      return true;
    },
    systemShuttingDown() {
      shutdownAt = now();
    },
  };
}
