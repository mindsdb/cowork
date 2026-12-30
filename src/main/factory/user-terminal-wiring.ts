/*
 * The user's terminal tabs (user-terminal.ts) built from desktop main's real
 * parts, and the window's IPC to them. app.ts registers the IPC in setupIPC,
 * adds View › Terminal to the menu, ends another account's shells when the
 * main window loads a new document, and ends every shell when the main window
 * closes and before the app quits. A sign-out keeps the shells, since it
 * keeps the account's data folder.
 *
 * Every call answers only the main window's top-level frame; any other sender,
 * or any call once the main window is gone, gets the empty answer and changes
 * nothing. The start call takes exactly one
 * argument, a folder: a call that adds a command, a shell or an environment
 * starts nothing. No other IPC, sidecar route or tool reaches a tab's input.
 * runSignInTab() is desktop main's own call, for a vendor's login off a Mac:
 * the window gets the event that names the tab to show, and nothing more.
 */

import { randomUUID } from 'node:crypto';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dialog, ipcMain, Menu, type BrowserWindow, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';

import { diagnostic } from '../../shared/diagnostics';
import type { PersonalHarness } from '../../shared/factory-cli';
import { IPC } from '../../shared/ipc-channels';
import type { PtyHostForeground, UserTerminalForeground } from '../../shared/user-terminal';
import { userTerminalKey } from '../../shared/user-terminal-chords';
import { accountDataRoot } from '../cowork-home';
import { forkPtyChild } from './launch-wiring';
import { fromMainWindowTopFrame } from './sender-frame';
import { parseEtcShells, UserTerminals, type FolderCheck, type HarnessLogin, type ShellHost, type UserTerminalEvent } from './user-terminal';
import { setUserTerminalAvailable, userTerminalAvailable, USER_TERMINAL_MENU_ID } from './user-terminal-keys';
import { readSavedUserTerminals, writeSavedUserTerminals } from './user-terminal-store';

const FOREGROUND_TIMEOUT_MS = 2_000;

const UNKNOWN: UserTerminalForeground = { kind: 'unknown' };

/* One tab's pty host: the same coding-pty-host.ts an agent's Terminal runs.
   The close check answers 'unknown' when the host is gone or doesn't answer
   within FOREGROUND_TIMEOUT_MS. */
export function forkShellHost(): ShellHost {
  const pty = forkPtyChild();
  return {
    start: pty.start,
    write: pty.write,
    resize: pty.resize,
    foreground: () => new Promise<PtyHostForeground>((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => finish(UNKNOWN), FOREGROUND_TIMEOUT_MS);
      timer.unref();
      const stopAnswers = pty.onMessage((message) => {
        if (message.type === 'process' && message.requestId === requestId) finish(message.foreground);
      });
      const stopGone = pty.onGone(() => finish(UNKNOWN));
      function finish(answer: PtyHostForeground) {
        clearTimeout(timer);
        stopAnswers();
        stopGone();
        resolve(answer);
      }
      if (!pty.send({ type: 'process', requestId })) finish(UNKNOWN);
    }),
    stop: pty.stop,
    onMessage: pty.onMessage,
    onGone: pty.onGone,
  };
}

/* Null when `shell` is a file this user can execute, else 127 for no such
   file and 126 for one that can't run, as a shell reports a command. */
export function shellStartCode(shell: string): number | null {
  try {
    if (!statSync(shell).isFile()) return 126;
    accessSync(shell, constants.X_OK);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 127 : 126;
  }
}

/* A folder on an unreachable network mount can hold a stat for a long time,
   so the stat runs off desktop main's thread. Only the errors that say the
   path isn't there read as missing (ELOOP for a link that loops); any other,
   such as EACCES after the user revokes the app's access, reads as
   unreadable. */
export async function checkFolder(folder: string): Promise<FolderCheck> {
  try {
    return (await stat(folder)).isDirectory() ? 'folder' : 'missing';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' ? 'missing' : 'unreadable';
  }
}

function listedShells(): readonly string[] {
  try {
    return parseEtcShells(readFileSync('/etc/shells', 'utf8'));
  } catch (error) {
    diagnostic('main.factory.user_terminal', 'WARNING', 'etc_shells_unreadable', error);
    return [];
  }
}

function emitTo(mainWindow: () => BrowserWindow | null): (event: UserTerminalEvent) => void {
  return (event) => {
    const window = mainWindow();
    if (!window || window.isDestroyed()) return;
    try {
      if (event.type === 'data') window.webContents.send(IPC.USER_TERMINAL_DATA, event.id, event.run, event.chunk);
      else if (event.type === 'show') window.webContents.send(IPC.USER_TERMINAL_SHOW_TAB, event.id);
      else window.webContents.send(IPC.USER_TERMINAL_CHANGED, event.list);
    } catch (error) {
      diagnostic('main.factory.user_terminal', 'WARNING', 'user_terminal_emit_failed', error);
    }
  };
}

export function createAppUserTerminals(mainWindow: () => BrowserWindow | null): UserTerminals {
  return new UserTerminals({
    accountRoot: () => accountDataRoot(),
    read: readSavedUserTerminals,
    write: writeSavedUserTerminals,
    forkHost: forkShellHost,
    parentEnv: () => process.env,
    home: homedir,
    newId: randomUUID,
    checkFolder,
    shellStartCode,
    listedShells,
    emit: emitTo(mainWindow),
  });
}

export type UserTerminalHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

export interface UserTerminalWindowActions {
  chooseFolder(window: BrowserWindow): Promise<string | null>;
  setAvailable(available: boolean): void;
}

/* Each channel's handler. A sender that isn't the main window's top frame
   gets each channel's empty answer. */
export function userTerminalHandlers(
  terminals: UserTerminals,
  mainWindow: () => BrowserWindow | null,
  actions: UserTerminalWindowActions,
): Record<string, UserTerminalHandler> {
  const trusted = (event: IpcMainInvokeEvent) => fromMainWindowTopFrame(event, mainWindow());
  return {
    [IPC.USER_TERMINAL_LIST]: (event) => (trusted(event) ? terminals.list() : null),
    [IPC.USER_TERMINAL_RESTORED_COUNT]: (event) => (trusted(event) ? terminals.restoredCount() : null),
    [IPC.USER_TERMINAL_OPEN]: (event, ...args) => (trusted(event) && args.length === 1 ? terminals.open(args[0]) : null),
    [IPC.USER_TERMINAL_RESTART]: (event, id) => (trusted(event) ? terminals.restart(id) : null),
    [IPC.USER_TERMINAL_CLOSE]: (event, id) => trusted(event) && terminals.close(id),
    [IPC.USER_TERMINAL_RENAME]: (event, id, name) => (trusted(event) ? terminals.rename(id, name) : null),
    [IPC.USER_TERMINAL_FOREGROUND]: (event, id) => (trusted(event) ? terminals.foreground(id) : UNKNOWN),
    [IPC.USER_TERMINAL_PAGE]: (event, id, run, after) => (trusted(event) ? terminals.page(id, run, after) : null),
    [IPC.USER_TERMINAL_INPUT]: (event, id, data) => { if (trusted(event)) terminals.write(id, data); },
    [IPC.USER_TERMINAL_RESIZE]: (event, id, cols, rows) => { if (trusted(event)) terminals.resize(id, cols, rows); },
    [IPC.USER_TERMINAL_CHOOSE_FOLDER]: (event) => {
      const window = mainWindow();
      return trusted(event) && window ? actions.chooseFolder(window) : null;
    },
    [IPC.USER_TERMINAL_SETTINGS_GET]: (event) => (trusted(event) ? terminals.settings() : null),
    [IPC.USER_TERMINAL_SETTINGS_SET]: (event, change) => (trusted(event) ? terminals.changeSettings(change) : null),
    [IPC.USER_TERMINAL_AVAILABLE]: (event, available) => {
      if (trusted(event) && typeof available === 'boolean') actions.setAvailable(available);
    },
    /* The in-app browser's page can hold the keyboard while the window's own
       elements look focused, so the window asks for it back before it
       focuses a terminal. */
    [IPC.USER_TERMINAL_FOCUS_WINDOW]: (event) => {
      const window = mainWindow();
      if (trusted(event) && window) window.webContents.focus();
    },
  };
}

let terminals: UserTerminals | null = null;

export function registerUserTerminalIpc(mainWindow: () => BrowserWindow | null): void {
  terminals ??= createAppUserTerminals(mainWindow);
  const handlers = userTerminalHandlers(terminals, mainWindow, {
    chooseFolder: async (window) => {
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
    setAvailable: (available) => {
      setUserTerminalAvailable(available);
      const item = Menu.getApplicationMenu()?.getMenuItemById(USER_TERMINAL_MENU_ID);
      if (item) item.visible = available;
    },
  });
  for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
}

/* View › Terminal, hidden until the window reports that it shows the
   Terminal, with the panel's own key beside it: Cmd+J on a Mac and Ctrl+`
   elsewhere. registerAccelerator: false leaves the key unregistered only on
   Windows and Linux, where the window's key handler takes it and, inside a
   frame, desktop main (bindWorkspaceClose). On macOS the menu's key equivalent
   fires for any Cmd+J the page leaves unprevented, so the window's key handler
   (UserTerminalPanel.tsx) prevents the Terminal's chords. */
export function userTerminalMenuItem(mainWindow: () => BrowserWindow | null, platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions {
  return {
    id: USER_TERMINAL_MENU_ID,
    label: 'Terminal',
    accelerator: `CmdOrCtrl+${userTerminalKey('toggle', platform === 'darwin').key}`,
    registerAccelerator: false,
    visible: false,
    click: () => {
      const window = mainWindow();
      if (window && !window.isDestroyed()) window.webContents.send(IPC.USER_TERMINAL_TOGGLE);
    },
  };
}

/* Runs a vendor's own login in a tab of the Terminal panel, and answers
   whether it signed in. False, with nothing started, while the window doesn't
   show the Terminal. */
export async function runSignInTab(login: HarnessLogin): Promise<boolean> {
  return terminals && userTerminalAvailable() ? terminals.signIn(login) : false;
}

/* Brings the harness's running login forward in the Terminal panel. */
export function showSignInTab(harness: PersonalHarness): void {
  terminals?.showSignIn(harness);
}

/* Runs when the main window loads a document again. Ends the old account's
   shells after an account switch, and any login that still runs, since the
   click that waits for its answer went with the old document. */
export function endOtherAccountUserTerminals(): void {
  terminals?.endIfAccountChanged();
  terminals?.endSignIns();
}

/* Ends every shell. The saved tab list stays for the next launch. At quit,
   no call starts a shell afterwards. */
export function stopUserTerminals(options: { readonly quitting: boolean }): void {
  if (options.quitting) terminals?.quit();
  else terminals?.stopAll();
}

/* How many tabs run a job, for an update restart's confirm. 0 before setupIPC
   creates the terminal service. */
export async function countUserTerminalJobs(): Promise<number> {
  return terminals ? terminals.jobCount() : 0;
}
