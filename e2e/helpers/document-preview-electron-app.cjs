/*
 * Isolated Electron host for e2e/document-preview-electron.spec.ts. It opens
 * one window with the main window's own webPreferences and preload, registers
 * the production document preview guard and frame access (attached as a shell
 * window, with app.ts's artifact frame registration over IPC), and adds the
 * server token and the window proof to loopback requests with app.ts's own
 * listener (server-token-listener.ts), given this window as the main window,
 * no Minds gate and no Vite dev port. The listener's gate is app.ts's direct
 * route gate, off until the spec sets `previewHost.routeGate`. No backend,
 * credentials, onboarding or access to the user's normal app profile. Needs
 * `npm run build` first, for dist/main.
 */
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('node:path');
const { guardDocumentPreviewFrames } = require('../../dist/main/main/document-preview-guard.js');
const { createServerFrameAccess } = require('../../dist/main/main/server-frame-access.js');
const { mainWindowWebPreferences } = require('../../dist/main/main/main-window-preferences.js');
const { requireDirectRoute, serverTokenListener } = require('../../dist/main/main/server-token-listener.js');
const { IPC } = require('../../dist/main/shared/ipc-channels.js');

const serverPort = process.env.PREVIEW_HOST_SERVER_PORT;
const token = process.env.PREVIEW_HOST_TOKEN;
const windowProof = process.env.PREVIEW_HOST_WINDOW_PROOF;

/* What the spec reads back through electronApp.evaluate (HostRecord in document-preview-electron.ts). */
globalThis.previewHost = { navigations: [], initiated: [], openedExternally: [], windowsCreated: 0, framesCreated: [], listenerCalls: [], routeGate: false, proxyRefusals: 0 };

/* Stands in for the OS browser, so the spec sees anything sent there. */
const recordExternalOpen = async (url) => { globalThis.previewHost.openedExternally.push(url); };
shell.openExternal = recordExternalOpen;
if (shell.openExternal !== recordExternalOpen) throw new Error('shell.openExternal could not be replaced');

app.setPath('userData', process.env.PREVIEW_HOST_PROFILE);
app.on('browser-window-created', () => { globalThis.previewHost.windowsCreated += 1; });

/* The preload reads the signed-in account synchronously when it loads. */
ipcMain.on(IPC.ACCOUNT_SIGNED_IN_SYNC, (event) => {
  event.returnValue = { accountId: null, legacyState: 'keep', organizationId: null };
});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 760, webPreferences: mainWindowWebPreferences(Number(serverPort)) });
  const guard = guardDocumentPreviewFrames(win.webContents);
  const access = createServerFrameAccess({ inProjectHtmlPreview: (frame) => guard.mayReadPreviewAssets(frame) });
  access.attachShellWindow(win.webContents);
  ipcMain.handle(IPC.ARTIFACT_FRAME_REGISTER, (event, url) => access.registerFrame(event.sender.id, event.senderFrame, url));

  /* Registered after the guard, so each sees what the guard saw or decided. */
  win.webContents.on('frame-created', (_event, { frame }) => {
    let name = null;
    try { name = frame ? frame.name : null; } catch { /* a disposed frame stays null */ }
    globalThis.previewHost.framesCreated.push(name);
  });
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    globalThis.previewHost.navigations.push({ url: event.url, cancelled: event.defaultPrevented });
    let initiator = null;
    try { initiator = event.initiator ? event.initiator.name : null; } catch { /* a disposed initiator stays null */ }
    globalThis.previewHost.initiated.push({ url: event.url, initiator });
  });

  const routeGate = requireDirectRoute(
    () => Number(serverPort),
    (url) => win.webContents.session.resolveProxy(url),
    () => { globalThis.previewHost.proxyRefusals += 1; },
  );
  const addServerToken = serverTokenListener({
    access,
    serverPort: () => Number(serverPort),
    token: () => token,
    windowProof: () => windowProof,
    mainWindow: () => (win.isDestroyed() ? null : win.webContents),
    viteDevPort: null,
    viteProxyPort: null,
    gate: (details, settle) => (globalThis.previewHost.routeGate ? routeGate(details, settle) : false),
  });
  win.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['http://127.0.0.1/*', 'http://localhost/*', 'http://*.localhost/*', 'http://0.0.0.0/*', 'http://[::ffff:7f00:1]/*'] },
    (details, callback) => {
      globalThis.previewHost.listenerCalls.push({ path: new URL(details.url).pathname, hadFrame: Boolean(details.frame) });
      addServerToken(details, callback);
    },
  );

  /* A download's request is already out when this fires; cancelling it keeps a save dialog from opening. */
  win.webContents.session.on('will-download', (_event, item) => item.cancel());

  await win.loadFile(path.join(__dirname, 'document-preview-electron.html'));
});
app.on('window-all-closed', () => app.quit());
