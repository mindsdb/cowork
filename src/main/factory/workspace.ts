import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ipcMain, type BrowserWindow, type Input, type IpcMainInvokeEvent } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import { savedWorkspace, type SavedWorkspace } from '../../shared/factory-workspace';
import { isLetterKey } from '../../shared/letter-key';
import { fromMainWindowTopFrame } from './sender-frame';
import { ctrlChordOf, takeUserTerminalChord } from './user-terminal-keys';

/* Version 3 saves one fixed tab and one tab per open work item. */
const WORKSPACE_FILE_VERSION = 3;

interface WorkspaceAccount {
  root: string;
  orgId: string | null;
}

interface WorkspaceEntry {
  orgId: string | null;
  layout: SavedWorkspace;
}

function readEntries(file: string): WorkspaceEntry[] {
  let data: string;
  try {
    data = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const document = JSON.parse(data);
  /* The previous formats stored arbitrary view tabs or split panes. Both start fresh. */
  if (document?.version === 1 || document?.version === 2) return [];
  if (document?.version !== WORKSPACE_FILE_VERSION || !Array.isArray(document.workspaces)) throw new Error('Unrecognized Factory workspace file');
  return document.workspaces.map((entry: WorkspaceEntry) => {
    if (!entry || (entry.orgId !== null && typeof entry.orgId !== 'string')) throw new Error('Invalid Factory workspace account');
    return { orgId: entry.orgId, layout: savedWorkspace(entry.layout) };
  });
}

export class WorkspaceStore {
  private lease: (WorkspaceAccount & { scope: string }) | null = null;

  constructor(private readonly account: () => WorkspaceAccount | null) {}

  read() {
    this.lease = null;
    const account = this.account();
    if (!account) throw new Error('Factory workspace needs an active account');
    const entries = readEntries(path.join(account.root, 'factory-workspace.json'));
    const layout = entries.find(entry => entry.orgId === account.orgId)?.layout ?? null;
    const scope = randomUUID();
    this.lease = { ...account, scope };
    return { scope, layout };
  }

  save(scope: unknown, value: unknown): void {
    const account = this.account();
    if (!this.lease || !account || this.lease.scope !== scope
      || this.lease.root !== account.root || this.lease.orgId !== account.orgId) {
      throw new Error('Factory workspace changed account');
    }
    const layout = savedWorkspace(value);
    const file = path.join(account.root, 'factory-workspace.json');
    const workspaces = readEntries(file).filter(entry => entry.orgId !== account.orgId);
    workspaces.push({ orgId: account.orgId, layout });
    mkdirSync(account.root, { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify({ version: WORKSPACE_FILE_VERSION, workspaces }) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}

/* What the window tells desktop main about who has its keys. */
export interface WorkspaceKeys {
  /* Whether Factory shows, so the close chord closes its active tab. */
  captureClose(active: boolean): void;
  /* Whether a terminal has focus, in Cowork, Code or Factory. */
  terminalFocused(focused: boolean): void;
}

/* The native File menu owns Cmd+W on macOS. Intercept exactly that chord before
   the menu accelerator hides the window; other modes keep the native menu.
   Elsewhere the chord is Ctrl+W, which a focused terminal keeps: main leaves it
   alone there, and the window keeps it from the menu (useTerminalKeys.ts).

   Chromium's own Ctrl+Shift+V pastes text alone, so an image on the clipboard
   never reaches the page. While the window says a terminal has focus, main
   makes that chord a full paste, as Cmd+V is on a Mac.

   The window's own key handler can't see a key pressed inside a frame, such as
   an artifact's preview. On a Mac, View › Terminal's Cmd+J still works there.
   Elsewhere main takes the panel's key itself while a frame has focus, by the
   key's place. The menu's accelerator would match another key on some
   layouts, such as Ctrl+Ö on a German one, and no key on a British one. */
export function bindWorkspaceClose(window: BrowserWindow, platform: NodeJS.Platform = process.platform): WorkspaceKeys {
  const { webContents } = window;
  const mac = platform === 'darwin';
  let active = false;
  let inTerminal = false;
  webContents.on('did-navigate', () => { active = false; inTerminal = false; });
  webContents.on('before-input-event', (event, key: Input) => {
    if (key.isComposing) return;
    if (!mac && key.type === 'keyDown') {
      if (inTerminal && isLetterKey(key, 'v') && key.control && key.shift && !key.alt && !key.meta) {
        event.preventDefault();
        webContents.paste();
        return;
      }
      const { focusedFrame } = webContents;
      if (ctrlChordOf(key) === 'toggle' && focusedFrame && focusedFrame !== webContents.mainFrame
        && takeUserTerminalChord(window, 'toggle', key.isAutoRepeat)) {
        event.preventDefault();
        return;
      }
    }
    if (!active || key.alt || key.shift) return;
    const close = mac ? key.key.toLowerCase() === 'w' && key.meta && !key.control
      : !inTerminal && isLetterKey(key, 'w') && key.control && !key.meta;
    if (!close) return;
    event.preventDefault();
    if (key.type === 'keyDown' && !key.isAutoRepeat) webContents.send(IPC.FACTORY_WORKSPACE_CLOSE_TAB);
  });
  return {
    captureClose: (next) => { active = next; },
    terminalFocused: (next) => { inTerminal = next; },
  };
}

export function registerWorkspaceIpc(
  window: () => BrowserWindow | null,
  account: () => WorkspaceAccount | null,
  keys: () => WorkspaceKeys | null,
) {
  const store = new WorkspaceStore(account);
  const checkFrame = (event: IpcMainInvokeEvent) => {
    if (!fromMainWindowTopFrame(event, window())) throw new Error('refused');
  };
  ipcMain.handle(IPC.FACTORY_WORKSPACE_READ, event => {
    checkFrame(event);
    return store.read();
  });
  ipcMain.handle(IPC.FACTORY_WORKSPACE_SAVE, (event, scope: unknown, layout: unknown) => {
    checkFrame(event);
    store.save(scope, layout);
  });
  ipcMain.handle(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, (event, active: unknown) => {
    checkFrame(event);
    if (typeof active !== 'boolean') throw new Error('Invalid Factory close handler');
    keys()?.captureClose(active);
  });
  ipcMain.handle(IPC.FACTORY_WORKSPACE_TERMINAL_FOCUSED, (event, focused: unknown) => {
    checkFrame(event);
    if (typeof focused !== 'boolean') throw new Error('Invalid terminal focus');
    keys()?.terminalFocused(focused);
  });
}
