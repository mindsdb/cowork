import { app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { FactoryRecordsDeleteResult, FactoryRecordsPending } from '../../shared/factory-records';
import { IPC } from '../../shared/ipc-channels';
import { accountDataRoot } from '../cowork-home';
import { listMindsOrgs } from '../minds-auth';
import { withServerLifecycle } from '../server-lifecycle';
import { canEditFactoryStore, factoryEditScope, noOtherServerLeft } from '../server-process';
import { dropAccountChatDrafts } from './chat-drafts';
import { readFactoryCliVersions } from './cli-versions';
import { readCodexBundledModels } from './codex-models';
import { openPersonalHarnessSignIn, readPersonalHarnessSignIn } from './personal-harness-sign-in';
import { captureFactoryLaunchDocument, forgetOwnersExitedFactoryTerminals, launchSidecarTarget } from './launch-wiring';
import { deleteAllRecords, pendingRecords, type RecordsDeleteDeps } from './records-delete';
import { revealServerLog } from './server-log-reveal';
import { factoryStartState, onFactoryStartState } from './restore-guard';
import { fromMainWindowTopFrame } from './sender-frame';

/* The window's side of the start guard: the published failure on request and
   on every change, and the failure screens' Show the log and Quit. Try again
   uses the existing IPC.SERVER_RESTART handler. */
export function registerFactoryStartIpc(mainWindow: () => BrowserWindow | null): void {
  ipcMain.handle(IPC.FACTORY_START_STATE_GET, () => factoryStartState());
  ipcMain.handle(IPC.FACTORY_SHOW_SERVER_LOG, () => revealServerLog());
  /* The normal quit: before-quit in app.ts stops the sidecar first. */
  ipcMain.handle(IPC.FACTORY_QUIT, () => { app.quit(); });
  onFactoryStartState((state) => {
    const window = mainWindow();
    if (window && !window.isDestroyed()) window.webContents.send(IPC.FACTORY_START_STATE, state);
  });
}

/* Whether the call came from the main window's main frame, as the coding
   terminal's handlers in app.ts and BrowserHost.fromMainFrame in
   browser-host.ts check. */
function fromMainFrame(mainWindow: () => BrowserWindow | null, event: IpcMainInvokeEvent): boolean {
  const window = mainWindow();
  return !!window && !window.isDestroyed() && event.senderFrame !== null && event.senderFrame === window.webContents.mainFrame;
}

/* The Factory health pane's read of the agent CLIs, and the Start box's read
   of the models the installed Codex ships with, answered only to the main
   window's main frame. */
export function registerFactoryHealthIpc(mainWindow: () => BrowserWindow | null): void {
  ipcMain.handle(IPC.FACTORY_CLI_VERSIONS, (event) => {
    if (!fromMainFrame(mainWindow, event)) throw new Error('refused');
    return readFactoryCliVersions();
  });
  ipcMain.handle(IPC.FACTORY_PERSONAL_SIGN_IN_STATUS, (event, harness: unknown) => {
    if (!fromMainWindowTopFrame(event, mainWindow()) || (harness !== 'claudeOwn' && harness !== 'codexOwn')) throw new Error('refused');
    return readPersonalHarnessSignIn(harness);
  });
  ipcMain.handle(IPC.FACTORY_PERSONAL_SIGN_IN_OPEN, (event, harness: unknown) => {
    if (!fromMainWindowTopFrame(event, mainWindow()) || (harness !== 'claudeOwn' && harness !== 'codexOwn')) throw new Error('refused');
    return openPersonalHarnessSignIn(harness);
  });
  ipcMain.handle(IPC.FACTORY_CODEX_MODELS, (event) => {
    if (!fromMainFrame(mainWindow, event)) throw new Error('refused');
    return readCodexBundledModels();
  });
}

/* The Library keeps each page's unsaved draft in the window's local storage,
   which Chromium writes to disk some seconds after a change, so a force-quit
   right after typing would lose the draft. The window asks for the write
   after each draft it stores, answered only to the main window's main frame. */
export function registerFactoryDraftIpc(mainWindow: () => BrowserWindow | null): void {
  ipcMain.handle(IPC.FACTORY_LIBRARY_DRAFTS_FLUSH, (event) => {
    if (!fromMainFrame(mainWindow, event)) throw new Error('refused');
    event.sender.session.flushStorageData();
  });
}

/* What the Records handlers call. Tests replace it. */
export interface FactoryRecordsIpc {
  /* A re-check of whether the window's current document belongs to the
     signed-in store, or null when it doesn't now (captureFactoryLaunchDocument). */
  readonly document: (window: BrowserWindow) => (() => boolean) | null;
  readonly deleteAll: (documentIsCurrent: () => boolean) => Promise<FactoryRecordsDeleteResult>;
  readonly pending: () => FactoryRecordsPending;
}

/* The ids of the person's organizations, or null when the read of their
   memberships failed or may have missed some (`complete: false` from
   listMindsOrgs), so Delete all marks every store as one a process may serve
   again. */
export async function organizationIds(): Promise<ReadonlySet<string> | null> {
  const list = await listMindsOrgs();
  return list.complete === false ? null : new Set(list.orgs.map((org) => org.id));
}

function factoryRecordsIpc(): FactoryRecordsIpc {
  const deps: RecordsDeleteDeps = {
    exclusive: withServerLifecycle,
    scope: factoryEditScope,
    servesScope: canEditFactoryStore,
    sidecar: launchSidecarTarget,
    accountRoot: () => accountDataRoot(),
    noOtherServerLeft,
    organizationIds,
    forgetExitedTerminals: (owner) => forgetOwnersExitedFactoryTerminals(owner),
    dropChatDrafts: dropAccountChatDrafts,
    fetch: (input, init) => fetch(input, init),
    now: () => new Date(),
  };
  return {
    document: captureFactoryLaunchDocument,
    deleteAll: (documentIsCurrent) => deleteAllRecords(deps, documentIsCurrent),
    pending: () => pendingRecords(deps),
  };
}

/* Settings › Factory › Records: Delete all, and the account's stores that
   still hold the records marker. Both answer only the main window's top
   frame, as the launch handlers in launch-wiring.ts do, and Delete all also
   only a document that belongs to the signed-in store. A refusal rejects,
   which the pane shows as a failure. */
export function registerFactoryRecordsIpc(
  mainWindow: () => BrowserWindow | null,
  records: FactoryRecordsIpc = factoryRecordsIpc(),
): void {
  function requireWindow(event: IpcMainInvokeEvent): BrowserWindow {
    const window = mainWindow();
    if (!window || !fromMainWindowTopFrame(event, window)) throw new Error('refused');
    return window;
  }
  ipcMain.handle(IPC.FACTORY_RECORDS_DELETE_ALL, (event) => {
    const documentIsCurrent = records.document(requireWindow(event));
    if (!documentIsCurrent) throw new Error('refused');
    return records.deleteAll(documentIsCurrent);
  });
  ipcMain.handle(IPC.FACTORY_RECORDS_PENDING, (event) => {
    requireWindow(event);
    return records.pending();
  });
}
