/* The paired test supplies one synthetic signed-in account. The real main-frame
   listener attaches the credentials only to the window's requests to the sidecar. */
const { app, BrowserWindow } = require('electron');
const { guardDocumentPreviewFrames } = require('../../dist/main/main/document-preview-guard.js');
const { serverTokenListener } = require('../../dist/main/main/server-token-listener.js');
const { libraryDocumentScope } = require('../../dist/main/main/factory/library-document.js');

app.setPath('userData', process.env.FACTORY_FIXTURE_PROFILE);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1380, height: 960, webPreferences: { sandbox: true, contextIsolation: true } });
  const guard = guardDocumentPreviewFrames(window.webContents);
  globalThis.attachFixtureStore = ({ backendPort, rendererPort, account, root, authToken, windowProof }) => {
    const scope = { owner: account, orgId: null, storeRoot: root };
    const currentScope = () => scope;
    const canEdit = (edit) => edit === scope;
    const documentScope = libraryDocumentScope(window.webContents, currentScope, canEdit);
    const listener = serverTokenListener({
      guard, mainWindow: () => window.webContents, serverPort: () => backendPort,
      token: () => authToken, windowProof: () => windowProof,
      viteDevPort: String(rendererPort), viteProxyPort: backendPort, gate: () => false,
      factoryEditScope: currentScope, canEditFactoryStore: canEdit,
      // Start's saved picks use the document-bound read. The fixture never launches an agent.
      libraryDocumentScope: documentScope, factoryLaunchDocumentScope: () => null,
    });
    window.webContents.session.webRequest.onBeforeSendHeaders(
      { urls: [`http://127.0.0.1:${rendererPort}/api/*`] }, listener,
    );
  };
  await window.loadURL('about:blank');
});
app.on('window-all-closed', () => app.quit());
