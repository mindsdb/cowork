import { diagnostic } from '../shared/diagnostics';
// MUST be first: sets the per-channel Electron app name (→ userData dir) before
// any module that reads app.getPath('userData') at load time (e.g. token-store),
// then starts the crash reporter so a native crash while the rest loads leaves
// a minidump.
import './app-identity';
import { app, autoUpdater, BrowserWindow, clipboard as systemClipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, screen, session, shell, systemPreferences, Tray } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { httpRequest } from './http-request';
import * as inspector from 'node:inspector';
import { pathToFileURL } from 'node:url';
import { installHideOnClose, shouldQuitWhenAllWindowsClosed } from './window-close';
import { IPC } from '../shared/ipc-channels';
import { devServerPort } from '../shared/server-port';
import { checkInstallStatus, runInstaller } from './installer';
import { canEditFactoryStore, currentOrgStoreRoot, factoryEditScope, ensureSidecarOnCurrentAccountRoot, placeSidecarOnCurrentAccountRoot, sidecarIsOnCurrentStores, sidecarIsStartingOnCurrentStores, startServer, stopServer, forceReapServer, isServerRunning, isServerStarting, getServerPort, getServerDiagnostics, getServerLogPath, resolveServerPort, fetchServerVersions, setServerStartedHook, activeStoreRoot, activeAccountDataRoot, runningServerPort, serverClearsPendingCredentials, SERVER_STOP_CEILING_MS, untilServerStartSettles, serverState, setServerStateListener, endServerSupervision, holdServerSupervision, serverRestartPending, startServerForWindow, stopServerForPerson, setServerStoreMoveHook, startFreshDataStore, upgradeDataStoreAndStart } from './server-process';
import { markStoresForSignOut, storesToClearAtSignOut } from './pending-credential-clear';
import { setUpdateNotifier, recreateVenvIfUnsupportedPython, repairServerInstall } from './server-updater';
import { recordUpdatePhase, registerUpdateJournalHandlers } from './update-journal';
import { registerKeepAwakeHandlers } from './keep-awake';
import { bindWorkspaceClose, registerWorkspaceIpc } from './factory/workspace';
import { registerFactoryNotifications } from './factory/notification-wiring';
import { registerFactoryDraftIpc, registerFactoryHealthIpc, registerFactoryRecordsIpc, registerFactoryStartIpc } from './factory/ipc';
import { pushFactoryAccountState, registerFactoryAccountIpc } from './factory/account-state';
import { bindFactoryLaunchDocument, captureFactoryLaunchDocument, factoryAgentsRunning, factoryQuitAskAgents, factoryScopeKey, factoryWorkspaceAccount, dropFactoryChatDraft, forgetExitedFactoryTerminals, registerFactoryLaunchIpc, reregisterFactoryAgentTokens, reregisterFactoryInference, revokeFactoryInferenceAccess, restoreFactoryAgents, restoreFactoryAgentsAgain, stopFactoryAgents, stopFactoryAgentsKeepingRows } from './factory/launch-wiring';
import { clearCloseMarker, startCloseMarker } from './factory/close-marker';
import { createQuitConfirm } from './factory/quit-confirm';
import { resetUserTerminalAvailable } from './factory/user-terminal-keys';
import { endOtherAccountUserTerminals, registerUserTerminalIpc, stopUserTerminals, userTerminalMenuItem } from './factory/user-terminal-wiring';
import { readDevMode } from './factory/dev-mode';
import { actOnLibraryAttachment } from './factory/library-attachment';
import { libraryDocumentScope } from './factory/library-document';
import { waitForReapedStartToSettle } from './factory/quit-wait';
import { factoryRunEnabled, initFactoryWorktrees } from './factory/worktrees';
import { terminalInputCounter } from './factory/redirects';
import { createAppCatalog, openApp as openComputerApp, registerComputerActions } from './computer-actions';
import { createAskBeforeStore, createSwitchStore } from './computer-ask-before';
import { callLogPath, createComputerNav, createFocusHistory, PRESS_VERIFY_MS, registerComputerNav, voiceStepsOn } from './computer-nav';
import { createVoiceV2 } from './voice-v2';
import { createVoiceStore } from './voice-store';
import { createVoiceAnton } from './voice-anton';
import { createWidgetCanvas, registerWidgetWindow, type WidgetCard } from './voice-widgets';
import { createDesktopRegistry } from './voice-desktops';
import { createResultStore } from './computer-results';
import { execFile as execFileCb } from 'node:child_process';
import { macScreenshotFolder, setVolume, takeScreenshot, type SystemDeps, type VolumeAsk } from './voice-system';
import { promisify } from 'node:util';
import { initUpdater, registerUpdateHandlers, feedServerUpdateStatus, stopUpdatePolling } from './updater';
import { awaitBootSettled, startUpdatesAfterBoot } from './boot-gate';
import { runBootAuth } from './boot-auth';
import { decideConfigured, probeServerReadiness, type ConfiguredAnswer, type ServerAnswer, type ServerReadiness } from './boot-configured';
import { installQuitSignalHandlers, quitSignalled } from './quit-signals';
import { awaitUpdateMaintenanceIdle } from './update-maintenance';
import { oauthConnect, cancelCurrentOAuth, relayRedirectUri } from './oauth-service';
import { filterExtraFields } from './oauth-extra-fields';
import { signInMethodForSpec, type SignInMethod, type SpecOAuthBlock } from './oauth-sign-in-method';
import { hasRequiredTokens } from './oauth-connect-result';
import { setRefreshToken, deleteRefreshToken, getRefreshToken as getOAuthRefreshToken } from './keychain-service';
import { serverMayReceiveTokens, serverTrust } from './app-secret';
import { fetchNotionPage as fetchNotionPageInMain, searchNotionPages as searchNotionPagesInMain } from './notion-pages';
import { fetchConnectionToolContext } from './connection-tool-context';
import { publishWithApproval as publishWithApprovalInMain } from './publish-approval';
import { forgetAccessMode, handOverAfterConnect, isAccessMode, setConnectionAccessMode, syncAppHeldMcpConnections } from './mcp-app-held';
import { cancelCustomMcpConnects, connectCustomMcp } from './custom-mcp-connect';
import { customMcpAvailable, customSummary, disconnectCustom, listCustomTools, reconnectCustom, setCustomTools } from './custom-mcp-manage';
import { checkCustomMcpRefreshesAfterResume, stopAllCustomRefreshLoops } from './custom-mcp-refresh';
import { CUSTOM_MCP_ENGINE } from './custom-mcp-routes';
import { OAUTH_CREDENTIALS, SCOPE_SEPARATORS } from './credentials';
import { startRefreshLoop, stopRefreshLoop, stopAllRefreshLoops, revokedConnections, refreshLoopKey, getPickerAccess } from './token-refresh';
import { resumeOAuthRefreshLoops } from './oauth-refresh-resume';
import { fetchAccountIdentity, buildRevokeRequest } from './oauth-identity';
import { openDrivePickerFlow, cancelCurrentDrivePicker, isValidDriveFileIds } from './drive-picker-service';
import { getPickedFiles, savePickedFiles, verifyPickedFiles, type PickedFile } from './picked-files';
import { saveTokens, getAccessToken, getRefreshToken, clearTokens, initTokenStore, setAuthChangedListener } from './token-store';
import { createRendererReady } from './renderer-ready';
import { holdQuitWriters, runQuitFlushes } from './quit-flush';
import { refreshTokensOnly, refreshMindsCredentialAfterResume, handOffMindsCredentialToStartedSidecar, beginMindsCredentialSignOut, endMindsCredentialSignOut, commitMindsSignIn, selectEntitledOrg, scheduleRefresh, cancelScheduledRefresh, revokeDeviceKeyAndEndSession, holdKeycloakLogout, startPendingKeycloakLogoutRetries, getRevokeToken, freshAccessToken, listMindsOrgs, switchMindsOrg, setOrgSwitchAgentSteps, KEYCLOAK_AUTH_URL, KEYCLOAK_REGISTRATION_URL, KEYCLOAK_TOKEN_URL, SIGNUP_CALLBACK_TIMEOUT_MS } from './minds-auth';
import { clearUserSuppliedMindsKey, establishMindsCredential, forgetMindsCredential, hasUserSuppliedMindsCredential, resolveMindsCredential, setUserSuppliedMindsKey } from './minds-credential';
import { isMindsResumeCredentialGateActive, resetMindsResumeCredentialGate, settleMindsResumeCredentialGate, waitForMindsResumeCredential } from './minds-resume-gate';
import {
  gateMindsResponseCreationRequest,
  mindsRuntimeCredentialRequirementFromHealth,
} from './minds-response-request-gate';
import { accountIdFromToken, accountLabelFromToken, desktopIdentityFromToken } from './jwt';
import { scrubEnvCredentials } from './logout-env';
import {
  beginSignOutRouting,
  endSignOutRouting,
  isSignOutRoutingActive,
  performSignOutCleanup,
  type SignOutDeps,
} from './sign-out';
import { finalizeSignIn } from './finalize-sign-in';
import { awaitSignOutSidecarFlush, startSignOutSidecarFlush } from './sign-out-restart';
import { SERVER_START_CAP_MS, type ServerControlResult, type ServerStartOptions } from '../shared/server-status';
import { devRendererUrl } from './dev-renderer-url';
import { BUILD_PREVIEW_API_ORIGIN, MINDS_API_HOST, MINDS_AUTH_HOST, MINDS_AUTH_SERVICE_URL } from './minds-urls';
import { createArtifactSharePermissionReader } from './artifact-share-permission';
import {
  validateAnthropic,
  validateMinds,
  validateOpenAICompatible,
} from './provider-validation';
import { sendEvent } from './analytics';
import { resolveRendererLoad, resolveBundledRendererLoad, getCachedVersion, rollbackUI } from './ui-updater';
import { registerUiFileProtocol } from './ui-file-protocol';
import { loadRendererUrl, reloadFocusedPage } from './renderer-reload';
import { isPackagedRun } from './launch-guard';
import { fakeMicSwitches } from './voice-fake-mic';
import { trustSystemCertificates } from './system-trust';
import {
  accountDataHome,
  adoptDefaultRootAsIncumbent,
  claimForRecordedIncumbent,
  needsOwnershipDecision,
  observePreExistingData,
  readActiveAccount,
  readActiveOrg,
  rendererAccountSession,
  settleOwnership,
  sweepStaleQuarantineRoots,
} from './account-data';
import { accountDataRoot, carryTermsConsentToFreshRoot, coworkHome, coworkEnvPath, coworkEnvPathIn, coworkStatePathIn, ensureAccountDataRoot, migrateLegacyHome, readEnvFile, buildKind, buildKindStrict } from './cowork-home';
import { usageEventsOn, writeUsageEventsPref } from './analytics-env';
import { checkChannelConsistency } from './channels';
import { loadDesktopBrandImages, loadOrgIconDataUris } from './org-branding';
import { resolveChannelIconPath } from './app-icon';
import { applyChannelUvIsolation, primeLoginShellPath } from './uv-paths';
import { shellAutoUpdateEnabledFor } from './shell-auto-update-rollout';
import { getShellAutoUpdateSnapshot, onShellAutoUpdateSnapshot, skipLaunchUpdate } from './shell-auto-update-runtime';
import { getServerAuthToken, getWindowProof, authHeader, envForRenderer } from './server-auth';
import { getAppDisplayVersion } from './server-source';
import { unifiedVersion, SKEW_WARN_DAYS } from '../shared/version';
import { detectClaudeCode } from './coding-mode';
import { nativeFolderPicker } from './native-folder-picker';
import { isDevServerNavigation, isSelfReload, normalizeExternalBrowserUrl } from './external-url';
import { registerRendererPermissions } from './renderer-permissions';
import { guardDocumentPreviewFrames, type DocumentPreviewGuard } from './document-preview-guard';
import { createServerFrameAccess } from './server-frame-access';
import { mainWindowWebPreferences } from './main-window-preferences';
import { addRedoOnCmdY, EDIT_MENU_ID } from './edit-menu';
import { gatesInOrder, holdWhileServerStarts, isSidecarCall, requireDirectRoute, serverTokenListener, sessionRecordsDeleted, type RequestGate } from './server-token-listener';
import { windowRequestLog } from './window-request-log';
import { startDesktopLog } from './desktop-log';
import {
  startCodingTerminal,
  type CodingTerminalOptions,
  getCodingTerminalMode,
  writeToCodingTerminal,
  resizeCodingTerminal,
  isCodingTerminalRunning,
  killCodingTerminal,
  killAllCodingTerminals,
  removeCodingTask,
} from './coding-terminal';
import { onInferenceIdentityChanged } from './minds-credential';
import { anthropicTerminalClient } from './coding-anthropic';
import { checkTaskWork, type TaskWork } from './coding-workspace';
import { installMainExceptionHandler } from './main-error-dialog';
import { InAppBrowserHost } from './browser-host';
import { composeStartedHook } from './browser-register';
import { ComputerHost, readHelperProbe, type HelperProbe } from './computer-host';
import { helperBinaryPath } from './computer-helper';
import { computerOsOf, computerPlatform, type ComputerPlatform, type ExecFile } from './computer-platform';
import { ComputerTray, TRAY_PX, type TrayIcon } from './computer-tray';
import { ComputerWidgetWindow } from './computer-widget-window';
import { ARTIFACT_WIDGET_PAGE, COMPUTER_WIDGET_PAGE, computerControlArgument } from './main-window-preferences';
// An unpackaged run on macOS: Settings says how to build a missing helper.
/* An unpackaged run on an OS with a helper: Settings says how to build a missing one. */
const DEV_HELPER_OS = computerOsOf(process.platform) !== null && !app.isPackaged;
import { spawn as spawnProcess } from 'child_process';
import { markDownloaded } from './download-quarantine';
import { secondLaunchHandler, whyLockRefused } from './single-instance';
import { watchAllContents, watchMainLag } from './app-health';

/* One Cowork per build kind. A second launch hands over to the first window and
   exits before it is ready, so it never starts a server of its own or stops the
   first one's. Electron keys the lock on the userData folder, which
   ./app-identity sets per build kind, so a release build and a development
   build still run side by side. index.ts sends the headless HTML lint run
   elsewhere before this module loads, so an artifact check never takes it.
   Electron also refuses the lock when it can't write the userData folder,
   and that launch says so instead of exiting as if Cowork were open. */
if (!app.requestSingleInstanceLock()) {
  const userData = app.getPath('userData');
  if (whyLockRefused(userData) === 'unwritable') {
    diagnostic("main.app", "ERROR", "boot_user_data_unwritable", `[boot] Cowork can't write its data folder ${userData}`);
    dialog.showErrorBox(
      "MindsHub Cowork can't start",
      `Cowork can't write to its data folder:\n${userData}\n\nMake sure this folder belongs to you and is writable, then open Cowork again.`,
    );
    app.exit(1);
  } else {
    diagnostic("main.app", "INFO", "boot_second_instance_handed_over", '[boot] Cowork is already open; focusing its window');
    app.exit(0);
  }
}
app.on('second-instance', secondLaunchHandler({
  quitting: () => quitDrain !== null,
  shellUpdateStaged: () => ['ready-to-install', 'installing'].includes(getShellAutoUpdateSnapshot().phase),
  relaunch: () => app.relaunch(),
  window: () => mainWindow,
  reopenHidden: () => reopenMainWindow?.() ?? false,
  focus: () => focusMainWindow(),
}));

installMainExceptionHandler();

/* The in-app browser (browser-host.ts): Electron's own Chromium in the app's
 * window, which the agent drives through a loopback bridge. It starts
 * listening when the app is ready and registers with the sidecar only once
 * the UI says it shows the browser. */
const inAppBrowser = new InAppBrowserHost({
  serverPort: getServerPort,
  runningServerPort,
  authHeader,
  accountRoot: accountDataRoot,
  sidecarAccountRoot: activeAccountDataRoot,
  storesRoot: activeStoreRoot,
  downloadsDir: () => app.getPath('downloads'),
  markDownloaded,
  profileSession: (dir) => session.fromPath(dir),
  memorySession: (partition) => session.fromPartition(partition),
  fetch: (input, init) => fetch(input, init),
  electronVersion: () => process.versions.electron,
  userDataDir: () => app.getPath('userData'),
});

/* "Talk to your Mac" and "Talk to your PC" (computer-host.ts, ENG-5748,
 * ENG-5822): the helper, the loopback bridge anton's computer tool calls, the
 * floating widget and the menu-bar (tray) item. Everything starts only while
 * the person's setting is on, which main reads from the server after each
 * start and when Settings saves it. What differs by OS is computerOs's. */
const runComputerFile: ExecFile = async (file, args, options) => {
  // windowsHide: PowerShell and explorer.exe open no console window on Windows.
  const { stdout, stderr } = await promisify(execFileCb)(file, args, { ...options, encoding: 'utf8', windowsHide: true });
  return { stdout, stderr };
};
const computerOs: ComputerPlatform | null = computerPlatform(process.platform, {
  execFile: runComputerFile,
  listDir: (dir) => fs.promises.readdir(dir),
  home: app.getPath('home'),
  appName: app.getName(),
  helper: () => computerControl.helperRequest(),
  askForMediaAccess: (kind) => systemPreferences.askForMediaAccess(kind),
  microphoneStatus: () => systemPreferences.getMediaAccessStatus('microphone'),
  screenStatus: () => systemPreferences.getMediaAccessStatus('screen'),
  accessibilityTrusted: () => systemPreferences.isTrustedAccessibilityClient(false),
  // Electron's DIPs against physical pixels, where Electron has the conversion (Windows, Linux).
  screen: {
    dipToScreenRect: (win, rect) => (typeof screen.dipToScreenRect === 'function' ? screen.dipToScreenRect(win, rect) : rect),
    screenToDipPoint: (point) => (typeof screen.screenToDipPoint === 'function' ? screen.screenToDipPoint(point) : point),
  },
});
/* The document preview guard of the current main window, for the project
   HTML preview frame it marks. */
let mainPreviewGuard: DocumentPreviewGuard | null = null;
/* Which frames of the app's windows may reach the local server. Every window
   that loads the app's own page is attached before it loads. */
const serverFrameAccess = createServerFrameAccess({
  inProjectHtmlPreview: (frame) => mainPreviewGuard?.mayReadPreviewAssets(frame) ?? false,
});
function shellWindow(win: BrowserWindow): BrowserWindow {
  serverFrameAccess.attachShellWindow(win.webContents);
  return win;
}
/* A widget window: its top frame gets the token, so it never leaves the app's
   page for another one or opens a window. */
function widgetShellWindow(win: BrowserWindow): BrowserWindow {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  return shellWindow(win);
}
let computerHelperFile: string | null | undefined;
function computerHelperBinary(): string | null {
  if (computerHelperFile === undefined) {
    computerHelperFile = helperBinaryPath({
      platform: process.platform,
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    });
  }
  return computerHelperFile;
}
const computerWidget = new ComputerWidgetWindow({
  create: (options) => shellWindow(new BrowserWindow(options)),
  webPreferences: () => mainWindowWebPreferences(getServerPort(), computerControlArgument(computerControl.supported(), DEV_HELPER_OS, computerOs?.os ?? null)),
  load: (win) => loadComputerWidget(win),
  displayBounds: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
  cursor: () => screen.getCursorScreenPoint(),
  onFocus: (focused) => computerControl.widgetWindowFocus(focused),
  onGone: () => computerControl.widgetGone(),
});
/* The menu-bar item's icon at TRAY_PX: the org's, else the stock bear as a template. */
function computerTrayIcon(brand: string | null): TrayIcon {
  const size = { width: TRAY_PX, height: TRAY_PX };
  if (brand) {
    const image = nativeImage.createFromDataURL(brand);
    if (!image.isEmpty()) return { bitmap: image.resize({ ...size, quality: 'best' }).toBitmap(), template: false };
  }
  const bear = nativeImage.createFromPath(path.join(path.dirname(getIconPath()), 'tray', 'bearTemplate@2x.png'));
  return { bitmap: bear.isEmpty() ? Buffer.alloc(TRAY_PX * TRAY_PX * 4) : bear.resize(size).toBitmap(), template: true };
}
/* The taskbar's theme, where the OS themes it apart from apps (Windows); null follows the app theme. */
let taskbarDark: boolean | null = null;
const readTaskbarTheme = (): void => {
  void computerOs?.taskbarDark().then((dark) => {
    if (dark === taskbarDark) return;
    taskbarDark = dark;
    computerTray.repaint();
  }).catch(() => {});
};
const computerTray = new ComputerTray({
  createTray: (image) => new Tray(image),
  createImage: (bitmap, size) => nativeImage.createFromBitmap(bitmap, { width: size, height: size, scaleFactor: 2 }),
  buildMenu: (template) => Menu.buildFromTemplate(template),
  icon: computerTrayIcon,
  menuBarDark: () => taskbarDark ?? nativeTheme.shouldUseDarkColors,
  templateImages: computerOs?.templateTrayIcons ?? true,
  onToggleWidget: () => computerControl.toggleWidget(),
  onTurnOff: () => void computerControl.turnOffFeature(),
  onListen: () => computerControl.toggleTalk(),
  onType: () => computerControl.trayType(),
  onStop: () => void computerControl.trayStop(),
  onSettings: () => computerControl.openSettings(),
});
const computerControl: ComputerHost = new ComputerHost({
  platform: process.platform,
  computerPlatform: computerOs,
  helperBinary: computerHelperBinary,
  // windowsHide: the Windows helper is a console program; without it a console window stays open
  // while Computer control is on, and closing it ends the helper.
  spawn: (file, args) => spawnProcess(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }),
  ownerPids: () => [process.pid],
  serverPort: runningServerPort,
  authHeader,
  fetch: (input, init) => fetch(input, init),
  microphoneGranted: () => systemPreferences.getMediaAccessStatus('microphone') === 'granted',
  // What the OS says of this app's own screen and accessibility access: macOS only; Windows asks for neither.
  screenGranted: computerOs ? () => computerOs.screenGranted() : undefined,
  accessibilityGranted: computerOs ? () => computerOs.accessibilityGranted() : undefined,
  // The OS answers for the helper binary, which isn't always Electron's answer: Settings shows its.
  // Both helpers answer --probe (on Windows: allowed, as Windows asks for neither).
  probeHelper: () => new Promise<HelperProbe | null>((resolve) => {
    const file = computerHelperBinary();
    if (!file) { resolve(null); return; }
    execFileCb(file, ['--probe'], { timeout: 3_000, encoding: 'utf8', windowsHide: true }, (error, stdout) => resolve(error ? null : readHelperProbe(stdout)));
  }),
  recordStatus: !app.isPackaged && process.env.COWORK_VOICE_RECORD_DIR
    ? (line) => {
      const dir = String(process.env.COWORK_VOICE_RECORD_DIR);
      void fs.promises.mkdir(dir, { recursive: true }).then(() => fs.promises.appendFile(path.join(dir, 'computer-status.jsonl'), `${line}\n`, 'utf8')).catch(() => {});
    }
    : undefined,
  askMicrophone: () => computerOs?.askMicrophone() ?? Promise.resolve(false),
  openExternal: (url) => shell.openExternal(url),
  settingsFile: () => path.join(app.getPath('userData'), 'computer-control.json'),
  widget: computerWidget,
  tray: computerTray,
  mainWindow: () => mainWindow,
  registerShortcut: (accelerator, run) => {
    try { return globalShortcut.register(accelerator, run); } catch { return false; }
  },
  unregisterShortcut: (accelerator) => globalShortcut.unregister(accelerator),
  showSettings: () => {
    focusMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.COMPUTER_OPEN_SETTINGS);
  },
  buildMenu: (template) => Menu.buildFromTemplate(template),
});

/* The widget's page sits beside the main window's index.html. An OTA cache
   from before the widget has none, so the app-bundled one loads then. */
/* A floating widget's page (ENG-5836 Phase 7), with its card in the query. */
function loadArtifactWidget(win: BrowserWindow, card: WidgetCard): void {
  const query = `card=${encodeURIComponent(JSON.stringify({ title: card.title, artifact: card.artifact, ...(card.generating ? { generating: true } : {}) }))}`;
  const source = mainRendererSource;
  if (source.kind === 'dev-server') {
    void win.loadURL(`${new URL(ARTIFACT_WIDGET_PAGE, `${source.url}/`).href}?${query}`);
    return;
  }
  const renderer = source.kind === 'bundled' ? resolveBundledRendererLoad() : resolveRendererLoad();
  let page = path.join(path.dirname(renderer.path), ARTIFACT_WIDGET_PAGE);
  if (!fs.existsSync(page)) page = path.join(path.dirname(resolveBundledRendererLoad().path), ARTIFACT_WIDGET_PAGE);
  void win.loadURL(`${pathToFileURL(page).href}?${query}`);
}

function loadComputerWidget(win: BrowserWindow): void {
  const source = mainRendererSource;
  if (source.kind === 'dev-server') {
    void win.loadURL(new URL(COMPUTER_WIDGET_PAGE, `${source.url}/`).href);
    return;
  }
  const renderer = source.kind === 'bundled' ? resolveBundledRendererLoad() : resolveRendererLoad();
  let page = path.join(path.dirname(renderer.path), COMPUTER_WIDGET_PAGE);
  if (!fs.existsSync(page)) page = path.join(path.dirname(resolveBundledRendererLoad().path), COMPUTER_WIDGET_PAGE);
  void win.loadURL(pathToFileURL(page).href);
}

/* Re-hand the MindsHub credential, then the in-app browser's address, to every
 * sidecar that comes up.
 *
 * The sidecar holds both in memory only, so a process that just started holds
 * nothing: an auto-update, the sidebar's stop/start, and the installer's first
 * start all leave a signed-in user with `config_ready: false` until something
 * pushes again. Registered at module scope so the hook is in place before the
 * first start, whichever path gets there first. The hook slot holds one
 * function, so both steps run from one composed hook, each even when the other
 * fails.
 *
 * The credential step settles the resume barrier too: a sidecar restarting
 * mid-handoff is exactly when a turn is parked waiting for one. The browser
 * step also notices an account or organization switch (the sidecar restarts
 * on other stores) and changes the bridge's key. The OAuth step starts the
 * refresh loops of the connections on the store the sidecar now serves, so a
 * sign-in that moves the sidecar onto another account's data gets them too.
 *
 * The hosted agents' tokens go first. The steps after them can wait on a
 * Keycloak refresh and two loopback pushes, and the running agents' hooks
 * answer 401 until their tokens are registered again. The restore of the
 * stopped agents comes after the credential, which boot waits on. */
onInferenceIdentityChanged(revokeFactoryInferenceAccess);
setServerStartedHook(composeStartedHook(
  reregisterFactoryAgentTokens,
  handOffMindsCredentialToStartedSidecar,
  reregisterFactoryInference,
  restoreFactoryAgents,
  () => inAppBrowser.serverStarted(),
  () => computerControl.serverStarted(),
  async () => { void syncAppHeldMcpConnections(); },
  async () => { void resumeOAuthRefreshLoops(); },
  async () => { factoryNotifier?.refresh(); },
));

/* Every window follows the sidecar's state, so none keeps showing a backend
   that died, or one that came back. */
setServerStateListener((state) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try { win.webContents.send(IPC.SERVER_STATE, state); } catch { /* closing */ }
  }
  pushFactoryAccountState();
});

/* Every window follows whether Factory has an account, after each sign-in,
   refresh, sign-out and session loss. */
setAuthChangedListener(pushFactoryAccountState);

/* A move onto another account's or organization's stores ends the hosted
 * agents as a quit does and keeps their rows, as sign-out and the organization
 * switch's own stop do. */
setServerStoreMoveHook(stopFactoryAgentsKeepingRows);
setOrgSwitchAgentSteps({ stopKeepingRows: stopFactoryAgentsKeepingRows, restoreAgain: restoreFactoryAgentsAgain });

function getAntonEnvPath(): string {
  return coworkEnvPath();
}

function clearStoredProviderState(accountRoot: string): void {
  const statePath = coworkStatePathIn(accountRoot);
  if (!fs.existsSync(statePath)) return;
  try {
    const raw = fs.readFileSync(statePath, 'utf-8');
    const parsed = JSON.parse(raw) as { preferences?: Record<string, unknown> };
    if (!parsed || typeof parsed !== 'object') return;
    const prefs = parsed.preferences;
    if (!prefs || typeof prefs !== 'object') return;
    delete prefs.providers;
    delete prefs.modelMode;
    delete prefs.modelOverrides;
    delete prefs.providerStatus;
    delete prefs.providerStatusDetails;
    fs.writeFileSync(statePath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
  } catch (error) {
    diagnostic("main.app", "WARNING", "logout_failed_to_clear_provider_state", '[logout] failed to clear provider state', error);
  }
}

/* Whether this run is a packaged build. isPackagedRun (launch-guard.ts) also
   counts a copy of the signed binary renamed to `electron` as packaged, which
   `app.isPackaged` alone does not. */
const packagedRun = isPackagedRun({ isPackaged: app.isPackaged, defaultApp: process.defaultApp });

/* Dev only (voice test harness): COWORK_VOICE_FAKE_MIC=<wav> is the microphone. Before `ready`. */
for (const [name, value] of fakeMicSwitches(process.env, packagedRun)) app.commandLine.appendSwitch(name, value);

/* Set once a run has logged that it ignores DEV_MODE=live. */
let devModeLiveIgnoredLogged = false;

/** Read DEV_MODE from the Cowork config home's .env (coworkEnvPath()).
 *  Returns 'live', 'full', another value it does not know, or null.
 *
 * Defaults to null (OTA enabled). Set `DEV_MODE=live` for the Vite
 * dev-server flow, `DEV_MODE=full` to force the bundled renderer
 * and skip OTA updates.
 *
 * A packaged run, and any run with COWORK_DEV_HOME set, such as the factory
 * dev run, read `DEV_MODE=live` as unset (readDevMode, factory/dev-mode.ts)
 * and log that once. Any program running as the user can write the .env, and
 * the main window would otherwise load whatever answers on the dev server's
 * port, with the preload bridge and its terminal tabs, and the token listener
 * would add the bearer token and the window proof to that page's /api/
 * requests. The renderer source and the updater skip both read DEV_MODE
 * through here, so they agree.
 */
function getDevMode(): string | null {
  const reading = readDevMode(readEnvFile().DEV_MODE, { packaged: packagedRun, devHome: process.env.COWORK_DEV_HOME });
  if (reading.liveIgnored && !devModeLiveIgnoredLogged) {
    devModeLiveIgnoredLogged = true;
    if (reading.liveIgnored === 'packaged') diagnostic("main.app", "WARNING", "main_dev_mode_live_ignored_in_packaged_build");
    else diagnostic("main.app", "WARNING", "main_dev_mode_live_ignored_with_cowork_dev_home");
  }
  return reading.mode;
}

/** Read UI_UPDATE_MODE from the Cowork config home's .env. Defaults to 'auto'.
 *
 * ENG-858: this is now an env-only escape hatch, not a user-facing setting —
 * there is no Settings UI control for it. It exists for support (pin a user
 * to manual if a bad version ships) and QA (version-pinning during testing);
 * everyone else gets forced auto-apply at boot. */
function getUpdateMode(): 'auto' | 'manual' {
  const vars = readEnvFile();
  return vars.UI_UPDATE_MODE === 'manual' ? 'manual' : 'auto';
}

/** ENG-850 shell auto-update — on by default for `stable` and `prod`;
 *  `SHELL_AUTO_UPDATE_ENABLED=false` is the environment kill switch. */
function shellAutoUpdateEnabled(): boolean {
  const vars = readEnvFile();
  return shellAutoUpdateEnabledFor(buildKindStrict(), vars.SHELL_AUTO_UPDATE_ENABLED);
}

// Resolves once the boot-time server start has settled (server up, or
// decided-not-to-start because it isn't installed). serverConfigured() awaits
// this instead of polling, so cold-boot routing waits exactly as long as the
// real startup takes — uvicorn cold start included — rather than a fixed cap.
// Assigned synchronously in app.whenReady() so it exists before the renderer's
// init() can call through to checkConfigured().
let bootServerSettled: Promise<void> = Promise.resolve();

// Resolves once the boot-time update poll has settled (applied a server/UI
// update and reloaded, or decided nothing needs applying). The renderer awaits
// this via BOOT_AWAIT_READY before leaving the loading screen (ENG-749). Defaults
// to resolved so paths that never start the updater don't strand the gate.
let bootUpdateSettled: Promise<void> = Promise.resolve();
// True once the renderer waits on the launch screen for the boot gate.
let launchWaiting = false;
// Starts the updater after setup installs the server; set only on that path.
let startUpdatesAfterSetup: (() => void) | null = null;

// Ask the running server for its readiness. Reads `config_ready` from /health —
// the SAME signal the in-app chat gate uses (settings.config_status) — so
// routing and the chat gate read one identical value and cannot disagree.
async function serverConfigured(): Promise<ServerReadiness> {
  try { await bootServerSettled; } catch { /* boot start failed — fall through */ }
  return probeServerReadiness({
    isRunning: isServerRunning,
    isStarting: isServerStarting,
    isStartingOnCurrentStores: sidecarIsStartingOnCurrentStores,
    isOnCurrentStores: sidecarIsOnCurrentStores,
    moveToCurrentRoot: ensureSidecarOnCurrentAccountRoot,
    readHealth: readServerHealth,
  });
}

/**
 * Read readiness off the sidecar's /health.
 *
 * Output: the answer, or null when /health fails or has no `config_ready`.
 * Logs why it fell through.
 */
async function readServerHealth(): Promise<ServerAnswer | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${getServerPort()}/api/v1/health/`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      diagnostic("main.app", "WARNING", "checkconfigured_health_returned_http_falling_back_to_env", { status: res.status });
      return null;
    }
    const data = await res.json() as {
      config_ready?: boolean;
      provider?: string;
      minds_runtime_credential_required?: boolean;
    };
    if (typeof data.config_ready !== 'boolean') {
      diagnostic("main.app", "WARNING", "checkconfigured_health_had_no_config_ready_falling_back_to_env", '[checkConfigured] /health had no config_ready; falling back to .env');
      return null;
    }
    return {
      configured: data.config_ready,
      provider: data.provider ?? '',
      mindsRuntimeCredentialRequired: mindsRuntimeCredentialRequirementFromHealth(data),
    };
  } catch (err) {
    diagnostic("main.app", "WARNING", "checkconfigured_could_not_reach_server_health_falling_back_to_env", '[checkConfigured] could not reach server /health; falling back to .env:', err);
    return null;
  }
}

/**
 * Whether boot routing may enter the app, for SETTINGS_CHECK_CONFIGURED.
 *
 * Output: `{ configured, provider }`. Side effects: those of
 * `serverConfigured()`, and a keychain read when the sidecar is unreachable.
 */
function checkConfigured(): Promise<ConfiguredAnswer> {
  return decideConfigured({
    env: readEnvFile(),
    signOutRoutingActive: isSignOutRoutingActive,
    readServer: serverConfigured,
    hasMindsCredential: async () => Boolean(await resolveMindsCredential()),
  });
}

async function runtimeMindsCredentialRequirement(): Promise<boolean | null> {
  const readiness = await serverConfigured();
  // A missing field identifies an older or unreachable sidecar. The request
  // gate treats that as unknown and preserves the conservative wait.
  return readiness.kind === 'answered' ? readiness.answer.mindsRuntimeCredentialRequired : null;
}

// ─── Projects ────────────────────────────────────────────────
function getProjectsDir(): string {
  const userData = app.getPath('userData');
  return path.join(userData, 'projects');
}

function ensureProjectsDir() {
  const dir = getProjectsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function ensureDefaultProject() {
  ensureProjectsDir();
  const defaultDir = path.join(getProjectsDir(), 'default');
  if (!fs.existsSync(defaultDir)) {
    fs.mkdirSync(defaultDir, { recursive: true });
  }
  const antonDir = path.join(defaultDir, '.anton');
  if (!fs.existsSync(antonDir)) {
    fs.mkdirSync(antonDir, { recursive: true });
  }
}

// ─── Icons ───────────────────────────────────────────────────
// Channel-aware: non-prod builds show their badged icon (icon-<kind>.png) in the
// window/dock/taskbar, not the prod icon. Selection logic (+ fallback) lives in
// app-icon.ts so it's unit-tested; here we only resolve the assets dir.
function getIconPath(): string {
  const assetsDir = app.isPackaged
    ? path.join(process.resourcesPath, 'assets')
    : path.join(__dirname, '..', '..', '..', 'assets');
  return resolveChannelIconPath(buildKind(), assetsDir, fs.existsSync);
}

let mainWindow: BrowserWindow | null = null;
let factoryNotifier: ReturnType<typeof registerFactoryNotifications> | undefined;
let captureWorkspaceClose: ((active: boolean) => void) | null = null;
let activeLibraryDocument: ReturnType<typeof libraryDocumentScope> | null = null;
// Set once the app has started to quit, so closing the window on macOS stops
// meaning "hide it" (see window-close.ts).
let appQuitting = false;
// Set while the app quits to install an update, until the install gives up.
let quittingForUpdate = false;
let reopenMainWindow: (() => boolean) | null = null;
let activeInstall: { cancelled: boolean } | null = null;

// Pulls the desktop app back to the foreground after a browser-based
// flow (OAuth sign-in/connect, MindsHub login, the Drive Picker) hands
// control back to us — the OS default browser is frontmost after the
// redirect, and without this the user is left on the "you can close
// this tab" page with no indication the app already picked up the
// result.
function focusMainWindow() {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      app.focus({ steal: true }); // macOS: steal focus from the browser
    }
  } catch {}
}

// Disarms the self-heal armOtaSelfHeal set up for the main window's last
// load, if it is still armed. loadMainRenderer calls it before every load, so
// at most one self-heal watches the window at a time.
let disarmOtaSelfHeal: () => void = () => {};

// One-shot self-heal for an OTA load of the main window: if the activated
// bundle's main frame fails to load (missing/corrupt assets), roll it back and
// fall to the app-bundled renderer. Uses `.on()` (not `.once()`) so benign
// subframe / ERR_ABORTED events don't consume the listener before a real
// main-frame result; disarms on the first relevant main-frame outcome or a
// timeout.
function armOtaSelfHeal(win: BrowserWindow) {
  let done = false;
  const disarm = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    // A destroyed window's contents can no longer be reached, and they emit nothing more.
    if (win.isDestroyed()) return;
    win.webContents.removeListener('did-finish-load', onOk);
    win.webContents.removeListener('did-fail-load', onFail);
  };
  disarmOtaSelfHeal = disarm;
  const recover = (why: string) => {
    disarm();
    diagnostic("main.app", "ERROR", "main_ota_renderer_at_boot_rolling_back_to_bundled", `[main] OTA renderer ${why}, rolling back to bundled`);
    // Fire-and-forget: rollbackUI records the quarantine synchronously before
    // its first await, and the bundled renderer we load below doesn't depend on
    // the async cache shuffle. Swallow a rejected cleanup so it can't become an
    // unhandled rejection and take down the main process mid-self-heal.
    void rollbackUI().catch((err) => diagnostic("main.app", "ERROR", "main_ui_rollback_failed", '[main] UI rollback failed', err));
    if (!win.isDestroyed()) win.loadFile(resolveBundledRendererLoad().path);
  };
  const onOk = () => disarm();
  const onFail = (_e: unknown, code: number, _desc: string, _url: string, isMainFrame: boolean) => {
    if (!isMainFrame || code === -3) return; // subframe / benign abort — stay armed
    recover('failed to load');
  };
  // A bundle that hangs during parse fires neither event; treat the timeout as a
  // failure and roll back (same 15s the post-swap health check uses), rather
  // than leaving the user stuck on a hung renderer.
  const timer = setTimeout(() => { if (!done) recover('did not load within timeout'); }, 15000);
  win.webContents.on('did-finish-load', onOk);
  win.webContents.on('did-fail-load', onFail);
}

/* Where the main window's page comes from. createWindow decides it once per
   window, and every load of that window, the first and each reload, uses it. */
type MainRendererSource =
  /* DEV_MODE=live or VITE_DEV=1, in an unpackaged run only: the Vite dev
     server at `url`. `port` is Vite's port: the token listener also adds the
     headers to /api/ calls on it, and will-navigate lets the window reload
     from it. */
  | { kind: 'dev-server'; url: string; port: string }
  /* DEV_MODE=full: the app-bundled renderer, whatever the OTA cache holds. */
  | { kind: 'bundled' }
  /* Every other run: the OTA cache when it passes the folder check, else the bundled renderer. */
  | { kind: 'release' };

let mainRendererSource: MainRendererSource = { kind: 'release' };

/* Decides where the main window's page comes from, in this order:
   1. DEV_MODE=live: the Vite dev server (hot reload without a full build).
   2. VITE_DEV=1: the Vite dev server, as `npm run dev` starts it.
   3. DEV_MODE=full: the bundled renderer, skipping the OTA cache.
   4. Otherwise: the OTA cache, or the bundled renderer.
   Only an unpackaged run gets to the first two: a packaged run reads
   DEV_MODE=live as unset (getDevMode) and never reads VITE_DEV, so a page
   from the dev server's port never runs in a packaged build's main window.
   An unpackaged run with COWORK_DEV_HOME set also reads DEV_MODE=live as
   unset, so it skips the first step, but VITE_DEV=1 (`npm run dev`) still
   loads the dev server there. */
function chooseMainRendererSource(): MainRendererSource {
  const devMode = getDevMode();
  if (!packagedRun) {
    if (devMode === 'live') {
      const port = process.env.VITE_RENDERER_PORT || '5173';
      diagnostic("main.app", "INFO", "main_dev_mode_live_loading_from_http_localhost", `[main] DEV_MODE=live: loading from http://localhost:${port}`);
      return { kind: 'dev-server', url: `http://localhost:${port}`, port };
    }
    if (process.env.VITE_DEV === '1') {
      return { kind: 'dev-server', ...devRendererUrl(process.env) };
    }
  }
  if (devMode === 'full') {
    diagnostic("main.app", "INFO", "main_dev_mode_full_using_bundled_renderer_skipping_ota_cache", '[main] DEV_MODE=full: using bundled renderer, skipping OTA cache');
    return { kind: 'bundled' };
  }
  return { kind: 'release' };
}

/* In a packaged run without an active Node inspector (the launch guard's
   exception, launch-guard.ts), a request from the main window to the local
   server or its preview listener goes out only when the main window's session,
   the default session, routes it directly (requireDirectRoute in
   server-token-listener.ts). The gate asks for every such request as the last
   of the main window's gates (beforeLoopbackRouteCheck), right before the
   token listener adds the token. Chromium answers with the proxy setting in
   force when it is asked, so a setting changed while the app runs counts for
   every request that reaches the gate after the change, including a request
   that waited on an earlier gate while it changed. The window's first load
   never waits on the gate. A refused request is canceled and the app keeps
   running. Built once, so a run logs the refusal once, however many requests
   and windows it refuses. Null in every other run. */
const loopbackRouteGate: RequestGate | null = packagedRun && inspector.url() === undefined
  ? requireDirectRoute(
    getServerPort,
    (url) => session.defaultSession.resolveProxy(url),
    () => diagnostic('main.launch-guard', 'ERROR', 'launch_guard_refused_loopback_proxied'),
  )
  : null;

/* The main window's request gates, then the route check when this run has
   one (loopbackRouteGate). The route check runs last, after any wait on the
   gates before it, so its answer is the one in force when the token listener
   adds the token. */
function beforeLoopbackRouteCheck(gate: RequestGate): RequestGate {
  return loopbackRouteGate ? gatesInOrder(gate, loopbackRouteGate) : gate;
}

/* Loads the main window's page. Every load of the main window goes through
   here: createWindow's first load, the reload after a sign-out or after a
   sign-in that changes the data root, View > Reload and Force Reload, and a
   reload the page starts itself. A release load runs the folder check right
   before it (resolveRendererLoad), so a file of the OTA cache that changed
   since the last load sends the window to the bundled renderer. The renderer
   routes in memory in Electron (CoworkRouter.jsx), so its URL carries no
   query or fragment that a reload has to keep. */
function loadMainRenderer(win: BrowserWindow, ignoreCache = false): void {
  if (win.isDestroyed()) return;
  disarmOtaSelfHeal();
  const source = mainRendererSource;
  if (source.kind === 'dev-server') {
    loadRendererUrl(win.webContents, source.url, ignoreCache);
    return;
  }
  // One decision per load: for a release load, the folder check runs here, right before the load.
  const renderer = source.kind === 'bundled' ? resolveBundledRendererLoad() : resolveRendererLoad();
  diagnostic("main.app", "INFO", "main_loading_renderer_from", `[main] loading renderer from ${renderer.path}`);
  // Self-heal: arm BEFORE the load (so the result can't be missed) when
  // serving an activated OTA bundle. A bad hot-update rolls back to the
  // app-bundled renderer instead of re-loading the broken bundle every launch.
  if (renderer.kind === 'ota') armOtaSelfHeal(win);
  loadRendererUrl(win.webContents, pathToFileURL(renderer.path).href, ignoreCache);
}

const bootRenderer = createRendererReady();

function createWindow() {
  const icon = nativeImage.createFromPath(getIconPath());
  const source = chooseMainRendererSource();
  mainRendererSource = source;
  // Vite's port only while the window loads from the Vite dev server, which
  // only an unpackaged run does. The token listener below also adds the
  // headers to /api/ calls on it, and will-navigate lets the window reload
  // from it.
  const viteDevPort = source.kind === 'dev-server' ? source.port : null;
  // The port Vite's /api proxy forwards to, as src/renderer/vite.config.ts reads it.
  const viteProxyPort = viteDevPort !== null ? devServerPort(process.env) : null;

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    // The sidebar stays docked at every desktop width (it only becomes a
    // drawer on web) and holds at its 268px floor, so narrowing the window
    // only narrows the main content; 720 leaves that ~450px. It also keeps
    // the window out of the phone layout (< 640), whose MobileShell top bar
    // would collide with the embedded traffic lights.
    minWidth: 720,
    minHeight: 440,
    icon,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // Embed the macOS traffic lights in the renderer's titlebar row
    // (--titlebar-h, 64px). Coordinates are window-relative and set the
    // buttons' frame, which sits taller than the 12px lights: y:24 puts their
    // centre on the row's centre line (32px), level with the sidebar's toggle
    // and switch. x:26 is the sidebar's content line, so the lights head its
    // column. The sidebar's head row starts past them (titlebarLightsInset in
    // App.jsx).
    trafficLightPosition: process.platform === 'darwin' ? { x: 26, y: 24 } : undefined,
    backgroundColor: '#0a0a0f',
    show: false,
    webPreferences: mainWindowWebPreferences(getServerPort(), computerControlArgument(computerControl.supported(), DEV_HELPER_OS, computerOs?.os ?? null)),
  });
  // The in-app browser's tabs are children of this window; they close with it.
  inAppBrowser.attachWindow(mainWindow);
  bindFactoryLaunchDocument(mainWindow);

  // Marks the document preview frame, cancels navigations it starts, and
  // holds srcdoc subframes in place. Registered before the window loads
  // anything, so no frame is created unseen.
  mainPreviewGuard = guardDocumentPreviewFrames(mainWindow.webContents);
  shellWindow(mainWindow);

  /* The window the listener below gives the window proof to. Captured here, so
     a listener registered for this window never proves a later one's requests. */
  const proofWindow = mainWindow;
  const documentScope = libraryDocumentScope(proofWindow.webContents, factoryEditScope, canEditFactoryStore);
  activeLibraryDocument = documentScope;
  captureWorkspaceClose = bindWorkspaceClose(proofWindow);

  // Inject the server's bearer token into the requests the app's windows make
  // to the loopback API — including browser-initiated loads (images, iframes and
  // their relative sub-resources, downloads) that can't carry an Authorization
  // header from renderer JS, and requests that follow a 307 trailing-slash
  // redirect (Chromium strips the header on those; this re-adds it on the
  // redirected request). Done at the network layer so it's uniform and the
  // token never reaches the renderer. Scoped to our loopback server's origin
  // so it can't leak elsewhere. The window proof goes only on this window's
  // own top-level fetches, the same way.
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['http://127.0.0.1/*', 'http://localhost/*', 'http://*.localhost/*', 'http://0.0.0.0/*', 'http://[::ffff:7f00:1]/*'] },
    // Only a window's top-level frame gets the token everywhere; an artifact
    // frame gets it on its own artifact's routes, and any other frame's
    // request is cancelled (server-token-listener.ts, server-frame-access.ts).
    // Only a fetch from this window's top-level frame gets the proof. While a
    // server start is pending, every request to the server's address waits
    // until the start publishes the launch's values or ends without them
    // (untilServerStartSettles in server-process.ts). Then the Minds gate
    // holds response-creation requests until the resumed credential is
    // ready, and cancels them when it never is. Last, in a packaged run, a
    // request to the server's address or its preview listener waits for the
    // session's route to it and is canceled unless that route is direct
    // (loopbackRouteGate). The route check comes last because a proxy setting
    // can change while a request waits on the gates before it.
    serverTokenListener({
      access: serverFrameAccess,
      serverPort: getServerPort,
      token: getServerAuthToken,
      windowProof: getWindowProof,
      factoryEditScope,
      factoryLaunchDocumentScope: () => captureFactoryLaunchDocument(proofWindow),
      libraryDocumentScope: documentScope,
      canEditFactoryStore,
      mainWindow: () => (proofWindow.isDestroyed() ? null : proofWindow.webContents),
      viteDevPort,
      viteProxyPort,
      submitAttesting: (sessionId) => terminalInputCounter().submitAttesting(sessionId),
      gate: beforeLoopbackRouteCheck(gatesInOrder(
        holdWhileServerStarts(getServerPort, untilServerStartSettles),
        (details, settle) => gateMindsResponseCreationRequest(
          details,
          getServerPort(),
          isMindsResumeCredentialGateActive(),
          runtimeMindsCredentialRequirement,
          waitForMindsResumeCredential,
          (ready) => {
            if (!ready) {
              diagnostic("main.app", "WARNING", "minds_auth_response_creation_aborted_while_the_resumed_credential_remained_unavailable", '[minds-auth] response creation aborted while the resumed credential remained unavailable');
            }
            settle(ready);
          },
        ),
      )),
    }),
  );

  /* Once the sidecar answers a row's Delete records… with 204, or with the
     500 that says its cleanup failed after the commit, the kept Terminal
     output of that agent's exited Claude Code tab goes too, since it can
     replay what the records held (sessionRecordsDeleted in
     server-token-listener.ts). A tab still running keeps its output. The
     agent's unsent Chat text goes with its records. */
  /* The window's requests to the sidecar in desktop.log: a request that
     fails, and the Factory stream's open and its end (window-request-log.ts). */
  const windowRequests = windowRequestLog((url) => isSidecarCall(url, { serverPort: getServerPort, viteDevPort, viteProxyPort }));
  mainWindow.webContents.session.webRequest.onSendHeaders({ urls: ['http://127.0.0.1/*', 'http://localhost/*'] }, windowRequests.sent);
  mainWindow.webContents.session.webRequest.onResponseStarted({ urls: ['http://127.0.0.1/*', 'http://localhost/*'] }, windowRequests.responseStarted);
  mainWindow.webContents.session.webRequest.onErrorOccurred({ urls: ['http://127.0.0.1/*', 'http://localhost/*'] }, windowRequests.failed);
  mainWindow.webContents.session.webRequest.onCompleted(
    { urls: ['http://127.0.0.1/*', 'http://localhost/*'] },
    (details) => {
      windowRequests.completed(details);
      const sessionId = sessionRecordsDeleted(details, { serverPort: getServerPort, viteDevPort, viteProxyPort });
      if (sessionId === null) return;
      forgetExitedFactoryTerminals(sessionId);
      dropFactoryChatDraft(sessionId);
    },
  );

  // The source chooseMainRendererSource decided at the top of this function.
  loadMainRenderer(mainWindow);

  // DevTools no longer auto-open on launch. Still reachable on demand
  // via the View menu (Cmd+Option+I) when needed for debugging.
  // Opt back in by setting ANTON_DEVTOOLS=1.
  if (process.env.ANTON_DEVTOOLS === '1') {
    mainWindow.webContents.once('did-finish-load', () => {
      mainWindow?.webContents.openDevTools({ mode: 'detach' });
    });
  }

  // Right-click editing menu. Electron ships no default context menu, so
  // without this, right-click → Cut/Copy/Paste does nothing anywhere
  // (the app menu only provides the keyboard accelerators). Wire a
  // minimal editing menu for any editable field or text selection so
  // pasting an API key by right-click works — the onboarding/settings
  // screens are the most paste-heavy surface in the app.
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const { isEditable, editFlags, selectionText } = params;
    if (!isEditable && !selectionText) return;
    const template: Electron.MenuItemConstructorOptions[] = isEditable
      ? [
          { role: 'cut', enabled: editFlags.canCut },
          { role: 'copy', enabled: editFlags.canCopy },
          { role: 'paste', enabled: editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll' },
        ]
      : [{ role: 'copy', enabled: editFlags.canCopy }];
    Menu.buildFromTemplate(template).popup({ window: mainWindow! });
  });

  registerRendererPermissions(mainWindow.webContents, () => [computerWidget.contents]);

  // Open external links in the OS default browser instead of navigating Electron
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const browserUrl = normalizeExternalBrowserUrl(url);
    if (browserUrl) void shell.openExternal(browserUrl);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    // Allow dev server reloads, to Vite's own origin only. viteDevPort is null
    // in a packaged run already; the packaged gate here is the same one
    // chooseMainRendererSource uses.
    if (!packagedRun && isDevServerNavigation(url, viteDevPort)) return;
    // And a packaged document reloading ITSELF, which arrives here too: the
    // account switch, the organization switch and the sign-out all replace the
    // document rather than trying to scrub it, and blocking that is silent —
    // the URL is our own, so nothing opens in a browser and nothing is logged.
    // The reload goes through loadMainRenderer instead of going ahead as the
    // page asked, so it runs the folder check like every other load.
    if (isSelfReload(url, mainWindow?.webContents.getURL())) {
      event.preventDefault();
      const win = mainWindow;
      setImmediate(() => { if (win) loadMainRenderer(win); });
      return;
    }
    // Block navigation and open in OS browser
    event.preventDefault();
    const browserUrl = normalizeExternalBrowserUrl(url);
    if (browserUrl) void shell.openExternal(browserUrl);
  });

  // An account switch and an organization switch each load the document
  // again; another account's terminal shells end there. Each load also hides
  // the Terminal from the in-app browser's chords and View › Terminal until
  // the new document's Dock reports that it shows the Terminal.
  mainWindow.webContents.on('did-navigate', () => {
    endOtherAccountUserTerminals();
    resetUserTerminalAvailable();
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    // Start the boot-veil fade only now that the window is actually visible.
    // (A parse-time CSS animation would finish while the window is still
    // hidden behind `show:false`, so the black cover would be gone before the
    // first frame the user sees.) The welcome orb is already rendered by now,
    // so we only need a brief mask over the show moment — then fade quickly
    // into the animated orb. A long black hold reads as a hung/broken screen.
    setTimeout(() => {
      mainWindow?.webContents
        .executeJavaScript(
          "var v=document.getElementById('boot-veil');if(v)v.classList.add('boot-veil--fade');",
        )
        .catch(() => {});
    }, 140);
  });

  const sendWindowVisibility = (visible: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.APP_WINDOW_VISIBILITY, visible);
  };
  /* Windows ends the session: a sidecar that dies now must stay down. Electron
     sends this only once the session really ends, and Windows then ends the
     app, so it can't fail to follow. Electron sends powerMonitor's 'shutdown'
     only on macOS and Linux. */
  mainWindow.on('session-end', endServerSupervision);
  mainWindow.on('hide', () => sendWindowVisibility(false));
  mainWindow.on('minimize', () => sendWindowVisibility(false));
  mainWindow.on('show', () => sendWindowVisibility(true));
  mainWindow.on('restore', () => sendWindowVisibility(true));
  mainWindow.on('focus', () => sendWindowVisibility(true));

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (shouldQuitWhenAllWindowsClosed(process.platform) && BrowserWindow.getAllWindows().length === 0) appQuitting = true;
    killAllCodingTerminals();
    void stopFactoryAgents();
    stopUserTerminals({ quitting: appQuitting });
  });
  bootRenderer.watch(mainWindow.webContents);
  reopenMainWindow = installHideOnClose(mainWindow, process.platform, () => appQuitting).reopen;
}

// How long boot routing waits for the sidecar to be handed its credential.
// Routing is held across this (see the boot sequence), so it is sized to cover
// a Keycloak refresh plus a loopback PUT and no more; overrunning it costs a
// misrouted launch, not a broken one, and the refresh timer pushes again.
const BOOT_CREDENTIAL_TIMEOUT_MS = 15_000;

// How long signing in waits for a previous sign-out's sidecar restart before
// pressing on. Long enough to cover an ordinary restart, short enough that a
// pathological start does not read as a hung sign-in; overrunning it costs a
// slower sign-in, not a broken one (see the finalize handler).
const SIGN_OUT_FLUSH_SIGN_IN_WAIT_MS = 30_000;

// IPC handlers
// The full MindsHub sign-out, as a named function because two callers run
// it: the AUTH_LOGOUT handler below, and the one-time migration off a
// minted device key at boot. The sequence lives in `sign-out.ts`, which can
// be tested; the ordering inside it is load-bearing and is explained there
// step by step.
// What the voice call's computer tasks did lately, kept across calls in memory (ENG-5770); a sign-out forgets it.
const computerResults = createResultStore();
// Where the person was on screen, for "go back to what I had before" (ENG-5770); a sign-out forgets it too.
const computerFocus = createFocusHistory();

async function performMindsSignOut() {
  computerResults.clear();
  computerFocus.clear();
  beginMindsCredentialSignOut();
  beginSignOutRouting();
  try {
    await performSignOutCleanup(mindsSignOutDeps());
  } finally {
    endMindsCredentialSignOut();
    /*
     * The routing latch outlives the awaited half deliberately. This resolves
     * as soon as the credentials are gone, while the sidecar restart is still
     * running, and it is the reload from that moment that must not read
     * `config_ready` off a sidecar on its way down. Bounded by the start cap
     * so a wedged start cannot latch the app into "unconfigured" for good, and
     * 'idle' comes back immediately when there was no restart to wait for.
     */
    void awaitSignOutSidecarFlush(SERVER_START_CAP_MS).finally(endSignOutRouting);
  }
}

/*
 * Everything the sign-out sequence needs, wired once. The sequence itself and
 * the ordering rationale live in `sign-out.ts`, which can be tested; these are
 * the real implementations it drives.
 */
function mindsSignOutDeps(): SignOutDeps {
  // Read once with the stores, so the marks and the list agree on it.
  let serverClears: boolean | null = null;
  return {
    stopHostedAgentsKeepingRows: stopFactoryAgentsKeepingRows,
    getRevokeToken,
    getRefreshToken,
    revokeDeviceKeyAndEndSession,
    holdKeycloakLogout,
    cancelScheduledRefresh,
    cancelCurrentOAuth,
    clearTokens,
    settleMindsResumeCredentialGate,
    resetMindsResumeCredentialGate,
    forgetMindsCredential,
    isServerRunning,
    isServerStarting,
    getServerPort,
    httpRequest,
    getAuthHeader: authHeader,
    scrubEnvCredentials,
    captureSignOutStores: () => {
      const home = coworkHome();
      const active = readActiveAccount(home);
      const activeStore = activeStoreRoot();
      serverClears = serverClearsPendingCredentials();
      return {
        accountRoot: accountDataHome(home, active),
        stores: storesToClearAtSignOut(home, active, activeStore, serverClears),
        activeStore,
      };
    },
    markStoresForCredentialClear: (stores, activeStore) =>
      markStoresForSignOut(coworkHome(), stores, activeStore, serverClears),
    getAntonEnvPath: coworkEnvPathIn,
    clearStoredProviderState,
    startSidecarFlush: () => {
      void startSignOutSidecarFlush({
        isServerRunning,
        isServerStarting,
        serverRestartPending,
        stopServer,
        startServer,
        probeConfigReady,
      });
    },
    reloadRenderer: () => {
      setImmediate(() => {
        if (mainWindow) loadMainRenderer(mainWindow);
      });
    },
  };
}

/*
 * Reads `config_ready` back off the restarted sidecar for the flush's
 * diagnostic. Bounded twice over, the way the inline version was: the fetch
 * aborts at 3s and the race gives up at 3.5s, so a sidecar that is still
 * starting cannot hold the flush open.
 */
async function probeConfigReady(): Promise<boolean | null> {
  const healthPort = getServerPort();
  const healthRes = await Promise.race([
    fetch(`http://127.0.0.1:${healthPort}/api/v1/health/`, {
      signal: AbortSignal.timeout(3000),
    }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('health check timed out')), 3500),
    ),
  ]);
  if (!healthRes.ok) return null;
  const health = await healthRes.json() as Record<string, unknown>;
  return Boolean(health.config_ready);
}

function setupIPC() {
  ipcMain.handle(IPC.INSTALL_CHECK, async () => {
    return checkInstallStatus();
  });

  ipcMain.handle(IPC.INSTALL_START, async () => {
    if (!mainWindow) return false;
    if (activeInstall) return false;
    const state = { cancelled: false };
    activeInstall = state;
    try {
      // runInstaller now also spins up the python server as its final
      // visible step (so the install screen shows "Start Cowork server").
      const installed = await runInstaller(mainWindow, { shouldAbort: () => state.cancelled });
      if (installed) {
        startUpdatesAfterSetup?.();
        startUpdatesAfterSetup = null;
      }
      return installed;
    } finally {
      if (activeInstall === state) {
        activeInstall = null;
      }
    }
  });

  // Renderer can ask main where the server lives.
  ipcMain.handle('server:get-info', () => ({
    ...serverState(),
    port: getServerPort(),
    origin: `http://127.0.0.1:${getServerPort()}`,
  }));

  // A window's Start and Stop: Settings, the sidebar, the offline help, and the
  // Code view's own recovery, which starts without `byPerson`.
  ipcMain.handle('server:start', async (_event, request?: ServerStartOptions): Promise<ServerControlResult> => {
    const result = await startServerForWindow(request);
    return {
      running: !!result.ok,
      port: result.port ?? getServerPort(),
      error: result.reason,
      ...(result.stoppedByPerson ? { stoppedByPerson: true } : {}),
    };
  });
  ipcMain.handle('server:stop', async (): Promise<ServerControlResult> => {
    // Actually await the child's exit before resolving. The renderer
    // typically follows this with a serverStart() — without the wait,
    // the new python races the dying one for port 26866.
    await stopServerForPerson();
    return { running: false, port: getServerPort() };
  });
  // Diagnostics — last start error + recent stdout/stderr tail. The
  // renderer surfaces these in a help modal when the user wonders
  // why the backend is offline.
  ipcMain.handle('server:get-diagnostics', () => getServerDiagnostics());
  /* After the server would not open its local data store. Each handler takes
     no argument: startFreshDataStore and upgradeDataStoreAndStart read main's
     own record of the last start and refuse when it does not allow them. */
  ipcMain.handle(IPC.SERVER_DATA_STORE_START_FRESH, () => startFreshDataStore());
  ipcMain.handle(IPC.SERVER_DATA_STORE_UPGRADE, () => upgradeDataStoreAndStart());
  // The same quit as the menu's: before-quit drains the server first.
  ipcMain.handle(IPC.APP_QUIT, () => { app.quit(); });
  ipcMain.handle(IPC.ARTIFACT_FRAME_REGISTER, (event, url) => (
    serverFrameAccess.registerFrame(event.sender.id, event.senderFrame, url)
  ));

  // PKCE OAuth — opens a one-shot loopback server + the user's
  // default browser. Pure bridge: callers are responsible for any
  // persistence (token storage, env writes). MindsHub onboarding
  // goes through the dedicated `mindshub:*` handlers below so the
  // env file only gets touched once the user picks an LLM path.
  ipcMain.handle(IPC.OAUTH_CANCEL, () => {
    cancelCurrentOAuth();
    // The add-server form's Cancel sends this too, before the browser opens.
    cancelCustomMcpConnects();
    return true;
  });

  ipcMain.handle(IPC.OAUTH_CONNECT, async (_event, opts) => {
    const o = opts || {};

    // Builtin flow: renderer passes { engine, name } only.
    // Main owns the full flow — credentials never leave this process.
    if (o.engine && !o.authUrl) {
      const engine: string = o.engine;
      const labelName: string = o.name || '';
      if (!OAUTH_CREDENTIALS[engine]) {
        return {
          ok: false,
          code: 'oauth_credentials_missing',
          reason: `No OAuth credentials configured for "${engine}".`,
        };
      }
      let clientId: string;
      let clientSecret: string;
      try {
        const credsRes = await fetch(
          `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/${engine}/credentials`,
          { headers: authHeader() },
        );
        if (!credsRes.ok) {
          const err = await credsRes.json().catch(() => ({})) as { detail?: string };
          return {
            ok: false,
            code: credsRes.status === 422 ? 'oauth_credentials_missing' : undefined,
            reason: err.detail || `OAuth credentials not configured for "${engine}".`,
          };
        }
        const credsData = await credsRes.json() as { client_id: string; client_secret: string };
        clientId = credsData.client_id;
        clientSecret = credsData.client_secret;
      } catch {
        return { ok: false, reason: `Could not fetch OAuth credentials for "${engine}".` };
      }

      let oauthBlock: SpecOAuthBlock;
      let oauthMethodId: string;
      let declaredFieldNames: string[];
      try {
        const specRes = await fetch(
          `http://127.0.0.1:${getServerPort()}/api/v1/connectors/specs/${engine}`,
          { headers: authHeader() },
        );
        if (!specRes.ok) throw new Error(`HTTP ${specRes.status}`);
        const spec: unknown = await specRes.json();
        // 'mcp' (HubSpot, ENG-487) drives this identical PKCE flow under a
        // different method id — it authenticates against a provider's MCP
        // server rather than its REST API, same OAuth 2.1 + PKCE shape as
        // browser_oauth_builtin otherwise. Live-tested miss: this was the
        // actual entry point that never got widened alongside the renderer's
        // hardcoded 'browser_oauth_builtin' checks (methodHero.js,
        // DataVaultFormPanel.jsx) during code review — this is main-process
        // code, not renderer, so that pass never looked here.
        const builtinMethod = signInMethodForSpec(spec);
        oauthBlock = builtinMethod?.oauth ?? {};
        oauthMethodId = builtinMethod?.id ?? '';
        if (!oauthBlock?.auth_url || !oauthBlock?.token_url || !Array.isArray(oauthBlock?.scopes)) {
          return { ok: false, reason: `Connector spec for "${engine}" is missing OAuth configuration.` };
        }
        declaredFieldNames = (builtinMethod?.fields || [])
          .map((f) => f?.name)
          .filter((name: unknown): name is string => typeof name === 'string');
      } catch {
        return { ok: false, reason: `Could not load connector spec for "${engine}".` };
      }
      // A connector's own non-OAuth required fields declared alongside
      // browser_oauth_builtin (e.g. Google Ads' developer_token) — the
      // renderer collects them via the form and forwards them here, same
      // shape the web redirect flow already sends as extraFields to
      // startConnectorOAuth. Restricted to this connector's own declared
      // field names (see filterExtraFields) and merged into the saved
      // values below, after the OAuth-derived fields, so neither an
      // unrelated key nor a same-named spec field can shadow one.
      const extraFields = filterExtraFields(o.extraFields, declaredFieldNames);

      // supports_refresh defaults true (matches the server-side schema
      // default) when a spec doesn't declare it explicitly.
      const supportsRefresh = oauthBlock.supports_refresh !== false;

      const redirectUri = relayRedirectUri(MINDS_AUTH_HOST, oauthBlock.redirect_relay_path);
      if (redirectUri === null) {
        return { ok: false, reason: `Connector spec for "${engine}" has an invalid redirect relay.` };
      }

      const pkceResult = await oauthConnect({
        authUrl: oauthBlock.auth_url,
        tokenUrl: oauthBlock.token_url,
        clientId,
        clientSecret,
        scopes: oauthBlock.scopes,
        scopeSeparator: SCOPE_SEPARATORS[engine],
        extraAuthParams: oauthBlock.extra_auth_params,
        redirectPort: oauthBlock.redirect_port,
        redirectHost: oauthBlock.redirect_host,
        redirectUri,
        tokenAuthStyle: oauthBlock.token_auth_style,
      });
      if (!hasRequiredTokens(pkceResult, oauthBlock) || !pkceResult.access_token) {
        return { ok: false, reason: pkceResult.reason || 'OAuth flow did not return tokens.' };
      }
      focusMainWindow();

      // Fetch account email — needed as keychain key and for the vault
      // record's display name. The token exchange already succeeded at
      // this point, so retry once on a transient failure rather than
      // forcing the user to redo the whole consent flow.
      let accountIdentity: Awaited<ReturnType<typeof fetchAccountIdentity>> = { email: '' };
      for (let attempt = 0; attempt < 2 && !accountIdentity.email; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 500));
        accountIdentity = await fetchAccountIdentity(engine, pkceResult.access_token, pkceResult.extra);
      }
      const accountEmail = accountIdentity.email;
      if (!accountEmail) return { ok: false, reason: accountIdentity.reason || 'Could not retrieve account email.' };

      // Store refresh_token in OS keychain — never sent over the network.
      // Absent entirely for a supports_refresh: false connector.
      if (pkceResult.refresh_token) {
        await setRefreshToken(engine, accountEmail, pkceResult.refresh_token);
      } else {
        // A reconnect that issued none would otherwise leave the previous
        // grant's token here, and the refresh loop would post that one.
        try { await deleteRefreshToken(engine, accountEmail); } catch {}
      }

      const expiresAt = new Date(Date.now() + (pkceResult.expires_in ?? 3600) * 1000).toISOString();
      const tokenUrl: string = oauthBlock.token_url;

      // A server that has not proved the app secret gets no token.
      if (!serverMayReceiveTokens()) {
        try { await deleteRefreshToken(engine, accountEmail); } catch {}
        return {
          ok: false,
          reason: serverTrust() === 'untrusted'
            ? 'The backend could not be verified. Restart Cowork and try again.'
            : 'The backend is not running.',
        };
      }

      // Persist to vault — refresh_token intentionally excluded.
      const saveRes = await fetch(
        `http://127.0.0.1:${getServerPort()}/api/v1/connectors/connections/save`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeader() },
          body: JSON.stringify({
            connector_id: engine,
            // Save whichever method actually authenticated (e.g. 'mcp' for
            // HubSpot) — hardcoding 'browser_oauth_builtin' here would save
            // the wrong _method tag, breaking every downstream check keyed
            // off it (MCP tool discovery, the access-mode default, the
            // "Tool access" UI's gate) even though the PKCE flow itself
            // completed fine.
            method: oauthMethodId,
            name: labelName,
            replace_existing: Boolean(labelName),
            values: {
              ...extraFields,
              access_token: pkceResult.access_token,
              expires_at: expiresAt,
              account_email: accountEmail,
              ...(accountIdentity.name ? { account_name: accountIdentity.name } : {}),
              token_url: tokenUrl,
              scope: pkceResult.scope || oauthBlock.scopes.join(' '),
              auth_type: 'oauth',
            },
          }),
        },
      );
      if (!saveRes.ok) {
        // Roll back the keychain write from above (a no-op if this
        // connector has none, e.g. supports_refresh: false) — otherwise a
        // live refresh token is orphaned in the OS keychain with no vault
        // record ever pointing at it.
        try { await deleteRefreshToken(engine, accountEmail); } catch {}
        return { ok: false, reason: `Failed to save connection (${saveRes.status}).` };
      }
      const saved = await saveRes.json() as { ok: boolean; name?: string };
      const vaultSlug = saved.name || labelName;
      // A new connect of an account an earlier disconnect revoked.
      revokedConnections.delete(refreshLoopKey(engine, accountEmail));

      // Same rule as resumeOAuthRefreshLoops: a connector that never
      // refreshes (GitHub) gets no loop, which would otherwise mark it
      // needs_reconnect once its nominal expiry passes.
      if (supportsRefresh) {
        startRefreshLoop(engine, vaultSlug, accountEmail, expiresAt, tokenUrl, oauthBlock.token_auth_style, oauthBlock.refresh_token_optional === true);
      }
      if (oauthMethodId === 'mcp') {
        try {
          await handOverAfterConnect(engine, vaultSlug, pkceResult.access_token, expiresAt);
        } catch (err) {
          diagnostic("main.app", "WARNING", "oauth_mcp_app_held_hand_over_failed", `[oauth] could not hand over ${engine}/${vaultSlug} to the server:`, err);
        }
      }
      return { ok: true, name: vaultSlug, account_email: accountEmail };
    }

    // BYOK passthrough: renderer passes full OAuth opts, gets tokens back.
    const byokResult = await oauthConnect(o);
    if (byokResult.ok) focusMainWindow();
    return byokResult;
  });

  ipcMain.handle(IPC.OAUTH_PICK_DRIVE_FILES, async (_event, opts) => {
    const { engine, name, accountEmail, fileIds, projectName } = opts || {};
    if (!engine || !name || !accountEmail) return { ok: false, reason: 'engine, name, and accountEmail are required.' };
    if (!isValidDriveFileIds(fileIds)) return { ok: false, reason: 'Invalid file id.' };
    const access = await getPickerAccess(engine, accountEmail);
    if (!access.ok) return access;
    const pickResult = await openDrivePickerFlow(access.accessToken, access.apiKey, access.appId, accountEmail, fileIds);
    // Bring the app forward on failure too — this is the only place the
    // account-mismatch guidance the picker page fell back to shows up.
    focusMainWindow();
    if (!pickResult.ok) return pickResult;
    const newFiles = pickResult.files || [];
    // Nothing new picked (user cancelled) — return the existing persisted
    // list untouched rather than wiping it.
    if (newFiles.length === 0) {
      return { ok: true, files: await getPickedFiles(engine, name), newFiles: [] };
    }
    // The picker's PICKED callback firing doesn't guarantee Google actually
    // completed the per-file grant — confirm each file is readable with the
    // token we just minted before persisting it, so a broken grant surfaces
    // immediately instead of silently sitting in the list until Anton hits
    // a 403 on it later.
    const { verified, failed } = await verifyPickedFiles(access.accessToken, newFiles);
    // Tag each newly-verified file with the project it was picked for
    // (e.g. from the composer or a project's Project files rail) so the
    // Project files display can scope to just that project — untagged
    // (no projectName passed) when picked from connection-details, which
    // has no project context. merge_picked_files unions this with
    // whatever projects an already-picked file was tagged with before.
    const tagged = projectName
      ? verified.map((f) => ({ ...f, projects: [projectName] }))
      : verified;
    let files: PickedFile[];
    if (tagged.length > 0) {
      const saveResult = await savePickedFiles(engine, name, tagged);
      // Persistence failing here must surface as a real failure — the
      // renderer would otherwise show these files as granted/attached
      // when the server never actually recorded the grant, so a reload
      // later silently loses them.
      if (!saveResult.ok) return { ok: false, reason: saveResult.reason, failed };
      files = saveResult.files;
    } else {
      files = await getPickedFiles(engine, name);
    }
    // `files` is the connection's full accumulated grant (every file ever
    // picked) — correct for CustomizeView's "everything this app can
    // access" list, but callers that want "what did the user just pick in
    // THIS session" (e.g. attaching to the current message) need `tagged`
    // on its own, not the merged history.
    return { ok: true, files, newFiles: tagged, failed };
  });

  ipcMain.handle(IPC.OAUTH_CANCEL_PICKER, () => {
    cancelCurrentDrivePicker();
    return true;
  });

  ipcMain.handle(IPC.KEYCHAIN_REVOKE, async (_event, opts) => {
    const { engine, name, accountEmail } = opts || {};
    if (!engine || !name || !accountEmail) return { ok: false, reason: 'engine, name, and accountEmail are required.' };
    if (engine === CUSTOM_MCP_ENGINE) return { ok: false, reason: 'Custom MCP servers are disconnected through their own channel.' };
    revokedConnections.add(refreshLoopKey(engine, accountEmail));
    stopRefreshLoop(engine, accountEmail);
    // The refresh_token is the only thing that actually revokes the whole
    // grant with the provider — revoking an access_token (what
    // cowork-server's own revoke() does, since the vault never holds
    // refresh_token) only invalidates that one short-lived token, leaving
    // the underlying authorization standing indefinitely. Electron is the
    // only place that ever holds the real refresh_token, so this has to
    // happen here, before it's deleted from the keychain. Gated on
    // supports_revoke — false means silently skip, local cleanup only.
    try {
      const refreshToken = await getOAuthRefreshToken(engine, accountEmail);
      if (refreshToken) {
        const specRes = await fetch(
          `http://127.0.0.1:${getServerPort()}/api/v1/connectors/specs/${engine}`,
          { headers: authHeader() },
        );
        if (specRes.ok) {
          const spec = await specRes.json() as { form?: { methods?: SignInMethod[] } } | null;
          const builtinMethod = spec?.form?.methods?.find(
            (m) => m.id === 'browser_oauth_builtin' || m.id === 'mcp',
          );
          const oauthBlock = builtinMethod?.oauth;
          if (oauthBlock?.supports_revoke !== false && oauthBlock?.revoke_url) {
            // Some providers' revoke endpoints require the app's own
            // client_id/client_secret alongside the token (e.g. Supabase's
            // JSON-body /v1/oauth/revoke) rather than the generic RFC-7009
            // form-encoded `token=` shape — fetch credentials the same way
            // the connect flow above does, best-effort.
            let clientId = '';
            let clientSecret = '';
            try {
              const credsRes = await fetch(
                `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/${engine}/credentials`,
                { headers: authHeader() },
              );
              if (credsRes.ok) {
                const credsData = await credsRes.json() as { client_id?: string; client_secret?: string };
                clientId = credsData.client_id || '';
                clientSecret = credsData.client_secret || '';
              }
            } catch {}
            const { headers, body } = buildRevokeRequest(engine, refreshToken, clientId, clientSecret);
            await fetch(oauthBlock.revoke_url, { method: 'POST', headers, body });
          }
        }
      }
    } catch {}
    try { await deleteRefreshToken(engine, accountEmail); } catch {}
    try { await forgetAccessMode(engine, name); } catch {}
    try {
      await fetch(
        `http://127.0.0.1:${getServerPort()}/api/v1/connectors/connections/${engine}/${name}`,
        { method: 'DELETE', headers: authHeader() },
      );
    } catch {}
    return { ok: true };
  });

  // Desktop only: the renderer cannot hold the app secret this route needs.
  ipcMain.handle(IPC.CONNECTIONS_SET_ACCESS_MODE, async (_event, opts) => {
    const { engine, name, accessMode } = opts || {};
    if (typeof engine !== 'string' || !engine || typeof name !== 'string' || !name) {
      return { ok: false, reason: 'engine and name are required.' };
    }
    if (!isAccessMode(accessMode)) return { ok: false, reason: 'accessMode must be read, write or none.' };
    try {
      return await setConnectionAccessMode(engine, name, accessMode);
    } catch (err) {
      diagnostic("main.app", "WARNING", "connections_set_access_mode_failed", `[connections] access-mode change failed for ${engine}/${name}:`, err);
      return { ok: false, reason: 'Could not change tool access.' };
    }
  });

  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_CONNECT, (_event, opts) => connectCustomMcp(opts));
  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_TOOLS, (_event, opts) => listCustomTools(opts));
  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_SET_TOOLS, (_event, opts) => setCustomTools(opts));
  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_RECONNECT, (_event, opts) => reconnectCustom(opts));
  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_DISCONNECT, (_event, opts) => disconnectCustom(opts));
  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_AVAILABLE, () => customMcpAvailable());
  ipcMain.handle(IPC.CONNECTIONS_CUSTOM_MCP_SUMMARY, (_event, opts) => customSummary(opts));

  // Desktop only, for the same reason: these read pages with the app-held token.
  ipcMain.handle(IPC.NOTION_SEARCH_PAGES, (_event, opts) => searchNotionPagesInMain(opts?.name, opts?.query));
  ipcMain.handle(IPC.NOTION_FETCH_PAGE, (_event, opts) => fetchNotionPageInMain(opts?.name, opts?.page));
  // Desktop only: the side panel's MCP tool listing opens sessions with stored tokens.
  ipcMain.handle(IPC.CONNECTIONS_TOOL_CONTEXT, (_event, opts) => fetchConnectionToolContext(opts?.disabledConnections));
  // Desktop only: an approval to send connections' credentials needs the app secret.
  ipcMain.handle(IPC.PUBLISH_WITH_APPROVAL, (_event, opts) => publishWithApprovalInMain(opts));

  // ── MindsHub onboarding ──────────────────────────────────────
  // Logging in via Keycloak doesn't yet decide the user's LLM —
  // free users hit a paywall and may bail to BYOK. So login only
  // refreshes in-memory tokens + persists the refresh token to disk
  // (for next-launch silent refresh); writing ~/.anton/.env is
  // deferred to `mindshub:finalize` (or to host.saveSettings on the
  // BYOK path).
  // Shared by MINDSHUB_LOGIN and MINDSHUB_SIGNUP — the same loopback PKCE
  // exchange against Keycloak; only the browser entry point (login vs
  // registration form) and the callback patience differ. `anton-desktop`
  // is the only Keycloak client in the realm that allows loopback
  // (127.0.0.1) redirect URIs — `public-client` returns HTTP 400 for
  // those. Pulling org context into the token is handled post-auth by
  // ensureActiveOrg() in minds-auth.ts.
  const runMindsAuthFlow = async (authUrl: string, callbackTimeoutMs?: number) => {
    const result = await oauthConnect({
      clientId: 'anton-desktop',
      authUrl,
      tokenUrl: KEYCLOAK_TOKEN_URL,
      scopes: ['openid', 'profile', 'email', 'organization', 'offline_access'],
      callbackTimeoutMs,
    });
    if (result.ok && result.access_token) {
      if (!result.refresh_token) {
        // Session won't survive a restart without it — loud so a failing
        // machine's log explains the next-launch sign-out (ENG-761).
        diagnostic("main.app", "WARNING", "mindshub_auth_keycloak_returned_no_refresh_token_session_will_not_persist_across_restarts", '[mindshub:auth] Keycloak returned no refresh_token — session will not persist across restarts');
      }
      saveTokens(result.access_token, result.expires_in ?? 3600, result.refresh_token ?? '');
      scheduleRefresh(result.expires_in ?? 3600);
      focusMainWindow();
    }
    return result;
  };

  ipcMain.handle(IPC.MINDSHUB_LOGIN, () => runMindsAuthFlow(KEYCLOAK_AUTH_URL));

  // Sign-up (ENG-917): Keycloak's registration form, then the identical
  // code exchange. The long callback window covers the VERIFY_EMAIL pause —
  // the emailed link resumes the parked flow back to our loopback.
  ipcMain.handle(IPC.MINDSHUB_SIGNUP, () =>
    runMindsAuthFlow(KEYCLOAK_REGISTRATION_URL, SIGNUP_CALLBACK_TIMEOUT_MS));

  // Re-roll the access token using the stored refresh_token without
  // touching the env file. Used after Stripe checkout so the renderer
  // can re-decode roles and confirm the user is now paid.
  ipcMain.handle(IPC.MINDSHUB_REFRESH, async () => {
    const result = await refreshTokensOnly();
    // This bridge returns the refreshed JWT so the renderer can re-decode
    // roles after checkout. A pending sidecar handoff does not make that JWT
    // unusable for the caller; the handoff keeps its own bounded retry.
    if (result.status === 'ok' || result.status === 'handoff_pending') {
      return { ok: true, access_token: result.token };
    }
    // Superseded means a newer login/logout won the race while this
    // refresh was in flight — the store, not this exchange, holds the
    // truth. Report the current session instead of a false failure.
    if (result.status === 'superseded') {
      const current = getAccessToken();
      if (current) return { ok: true, access_token: current };
    }
    return { ok: false, reason: `Token refresh failed (${result.status}).` };
  });

  // Commit MindsHub as the LLM provider. The gateway takes the user's own
  // access token: auth's `/v1/authenticate/` picks its branch from the token's
  // shape and accepts a Keycloak JWT as readily as an `mdb_` key, provided the
  // JWT carries an active-organization claim. selectEntitledOrg is what
  // guarantees that claim, and picks an organization that can actually run
  // turns when the active one cannot.
  //
  // Nothing is minted and nothing is written: the token goes to the sidecar's
  // runtime holder, and the refresh timer keeps handing over a fresh one.
  // Renderer only calls this on the paid-user / Minds-as-LLM path.
  ipcMain.handle(IPC.MINDSHUB_FINALIZE, async (_e, organizationId?: string, chosenByUser?: boolean) => {
    const token = getAccessToken();
    if (!token) {
      diagnostic("main.app", "ERROR", "mindshub_finalize_no_cached_access_token_login_may_not_have_completed", '[mindshub:finalize] no cached access token — login may not have completed');
      return { ok: false, reason: 'No cached MindsHub access token.' };
    }
    // `chosenByUser` travels separately from the id because the id alone does
    // not say who decided. Today only the onboarding picker sends one, but a
    // caller that later passes a remembered id must not inherit "a person just
    // answered this" along with it (ENG-2199).
    // Compared strictly rather than coerced: this flag's whole job is to
    // suppress a fallback, so anything but a real `true` off the wire must not
    // arm it. Today's renderer sends a boolean or nothing, so this is the
    // contract written down rather than a hole being closed.
    // A move onto this account's data root changes it before the commit looks,
    // so the commit finds the sidecar in place and reports no change: the
    // move's own answer says the windows reload. A sidecar that is not
    // running after its start is no failure, since the commit starts one.
    let movedDataRoot = false;
    return finalizeSignIn({
      selectOrganization: () => selectEntitledOrg(token, {
        preferOrgId: organizationId,
        chosenByUser: chosenByUser === true,
      }),
      sessionStoreRoot: () => currentOrgStoreRoot(),
      isSidecarUp: () => isServerRunning() || isServerStarting(),
      moveSidecar: async () => {
        const placement = await placeSidecarOnCurrentAccountRoot();
        movedDataRoot = placement.kind === 'placed' && placement.movedDataRoot;
        return placement.kind !== 'move-failed';
      },
      awaitSignOutFlush: () => awaitSignOutSidecarFlush(SIGN_OUT_FLUSH_SIGN_IN_WAIT_MS),
      commit: async () => {
        const { dataRootChanged } = await commitMindsSignIn();
        return { dataRootChanged: dataRootChanged || movedDataRoot };
      },
      hasTermsConsent: () => readEnvFile().ANTON_TERMS_CONSENT === 'true',
      // The main window loads through loadMainRenderer, so the reload runs the
      // folder check; any other window reloads in place.
      reloadWindows: () => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (win.isDestroyed()) continue;
          if (win === mainWindow) loadMainRenderer(win);
          else win.webContents.reload();
        }
      },
    });
  });

  // The organizations this person belongs to, company ones first, and which
  // one their token names. Read here rather than in the renderer because the
  // renderer cannot reach Keycloak: auth's ingress names console origins in
  // its CORS allowlist and no Cowork host is among them.
  ipcMain.handle(IPC.MINDSHUB_LIST_ORGS, () => listMindsOrgs());
  // Whether the active organization lets this person share an artifact with
  // everyone in it, for the Share panel. Read here for the same CORS reason
  // as the organization list.
  const artifactSharePermission = createArtifactSharePermissionReader({
    userSuppliedCredential: hasUserSuppliedMindsCredential,
    accessToken: freshAccessToken,
    fetch: (url, init) => fetch(url, { signal: AbortSignal.timeout(10_000), ...init }),
    authServiceUrl: MINDS_AUTH_SERVICE_URL,
  });
  ipcMain.handle(IPC.MINDSHUB_ARTIFACT_SHARE_PERMISSION, () => artifactSharePermission.read());

  // Move this install to another organization: switch the session, mint and
  // commit a key there, remember the pick, and retire the key left behind.
  // The org's logo and icon: the renderer sends the URLs it got
  // from org-branding; the renderer's CSP loads no remote images, so main
  // downloads them (auth host only, cached on disk) and returns data: URIs,
  // setting the app icon on the way. null puts the stock icon back.
  ipcMain.handle(IPC.MINDSHUB_BRAND_IMAGES, async (_e, urls: unknown) => {
    const images = await loadDesktopBrandImages(
      urls && typeof urls === 'object' ? urls as Record<string, unknown> : null,
      { stockIconPath: getIconPath(), cacheRoot: path.join(coworkHome(), 'org-branding') },
    );
    // "Talk to your Mac" shows the same icon in its orb and menu-bar item; null is the stock bear.
    if (images !== null || !urls) computerControl.setBrandIcon(images?.iconUrl ?? null);
    return images;
  });

  // Each org's switcher icon, the same way: URLs in, data: URIs out.
  ipcMain.handle(IPC.MINDSHUB_ORG_ICON_URIS, (_e, urls: unknown) => loadOrgIconDataUris(
    urls,
    { cacheRoot: path.join(coworkHome(), 'org-branding') },
  ));

  ipcMain.handle(IPC.MINDSHUB_SWITCH_ORG, (_e, organizationId: string) =>
    switchMindsOrg(String(organizationId || '')));

  // Returns the in-memory access token if one is cached (e.g. boot-
  // time silent refresh already succeeded). Lets the Onboarding page
  // skip a redundant PKCE round-trip for returning users.
  ipcMain.handle(IPC.MINDSHUB_GET_CACHED_TOKEN, () => {
    return { access_token: getAccessToken() };
  });

  // Store (or clear) a MindsHub key the user supplied by hand and hand it to
  // the sidecar. The renderer sends it here rather than writing it as a
  // setting, so BYOK does not put a long-lived bearer back on disk.
  ipcMain.handle(IPC.MINDSHUB_SET_USER_KEY, async (_evt, rawKey: unknown) => {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    try {
      // Both helpers report whether the sidecar actually took the value. Say so
      // rather than reporting a bare success: the renderer diverts the key out
      // of the settings write on the strength of this answer, so a silent
      // `ok: true` on a failed hand-over is how the key ends up stored nowhere.
      const handedOver = key
        ? await setUserSuppliedMindsKey(key)
        : await clearUserSuppliedMindsKey();
      if (!handedOver) {
        return { ok: false, reason: 'Saved the key, but the local server did not take it. Try again in a moment.' };
      }
      return { ok: true };
    } catch (err) {
      diagnostic("main.app", "ERROR", "mindshub_set_user_key_failed", '[mindshub:set-user-key] failed:', err);
      return { ok: false, reason: (err as Error | null)?.message || 'Could not save the MindsHub key.' };
    }
  });

  // Authoritative "am I signed in?" read. The in-memory token is
  // process-lifetime only, so right after a launch (or after a missed
  // refresh window — laptop slept past the timer) it can be empty while
  // a perfectly valid refresh token sits on disk. Refresh on miss so the
  // Settings account card reflects the real session instead of showing
  // an authenticated user as signed out (ENG-761).
  ipcMain.handle(IPC.AUTH_GET_ACCESS_TOKEN, () => freshAccessToken());

  ipcMain.handle(IPC.AUTH_LOGOUT, performMindsSignOut);

  // Is there data on this machine that nobody has claimed and that the signed-in
  // account cannot be shown to own? Only the person at the keyboard knows, so
  // the shell asks them once. Until they answer, the account is already on its
  // own empty root, so nothing is exposed while the question is open.
  // Synchronous on purpose, and the only sendSync in the app. The renderer has
  // to purge the previous account's localStorage BEFORE React mounts, because
  // useDraft seeds its state during render from a key ('new') that every account
  // shares — an async answer arrives a frame too late and the previous account's
  // unsent text is already on screen and in state.
  ipcMain.on(IPC.ACCOUNT_SIGNED_IN_SYNC, (event) => {
    // The renderer blocks on this reply, and coworkHome() throws by design on a
    // mispackaged build-config, so it must answer even then.
    try {
      // Both fields are decided in account-data because the claim is there: the
      // renderer cannot see whether this session resolved onto the default root
      // or its own, nor that it has no name to resolve with.
      //
      // The organization rides the same round trip rather than a second
      // channel: the renderer needs both before React mounts, and a channel is
      // snapshot-locked protocol while a field is not.
      event.returnValue = {
        ...rendererAccountSession(coworkHome()),
        organizationId: readActiveOrg(accountDataRoot()),
      };
    } catch (err) {
      diagnostic("main.app", "WARNING", "account_could_not_resolve_the_signed_in_account", '[account] could not resolve the signed-in account', err);
      // No account means the purge is a no-op, so the verdict cannot matter.
      event.returnValue = { accountId: null, legacyState: 'keep' };
    }
  });

  ipcMain.handle(IPC.ACCOUNT_OWNERSHIP_PENDING, () => {
    const home = coworkHome();
    const active = readActiveAccount(home);
    if (!needsOwnershipDecision(home, active) || active.kind !== 'signed-in') {
      return { pending: false };
    }
    // The id goes to the renderer so its answer can name the account it was
    // asked about, and the label so a person can see who they are answering for.
    return {
      pending: true,
      accountId: active.accountId,
      accountLabel: accountLabelFromToken(getAccessToken()),
    };
  });

  ipcMain.handle(IPC.ACCOUNT_OWNERSHIP_DECIDE, async (_event, payload: unknown) => {
    const body = (payload ?? {}) as { keepExisting?: unknown; accountId?: unknown };
    const keepExisting = Boolean(body.keepExisting);
    const answeredFor = typeof body.accountId === 'string' ? body.accountId : null;
    const home = coworkHome();
    const active = readActiveAccount(home);

    // Re-check against disk rather than trusting the renderer, AND require the
    // answer to name the account it was asked about: the account can change
    // between the question and the answer, and applying one account's answer to
    // another would hand over the very root this exists to protect.
    if (active.kind !== 'signed-in' || !needsOwnershipDecision(home, active)) {
      return { ok: false, reason: 'not-pending' };
    }
    if (answeredFor !== active.accountId) {
      return { ok: false, reason: 'account-changed' };
    }

    if (!keepExisting) {
      // The account is already resolved to its own root and the existing data
      // stays for whoever owns it — but a sidecar started before the record
      // named this account may still be serving the default root, so it has to
      // be moved off the data the person just disclaimed.
      //
      // The terms answer comes with them. A fresh root is fresh in every other
      // respect, which is what was asked for, but the dotenv is per-account and
      // consent lives in it, so without this the reload below lands on the
      // terms screen — the same account being asked again, minutes after
      // answering, in a way that reads as having been signed out rather than as
      // having started fresh.
      carryTermsConsentToFreshRoot(home);
      settleOwnership(home);
      await ensureSidecarOnCurrentAccountRoot();
      return { ok: true, keptExisting: false };
    }

    // A claim can fail or lose a race, and reporting success then would reload
    // the renderer onto a root this account does not own — the person pressed
    // "this history is mine" and would see nothing, with no error.
    const claim = adoptDefaultRootAsIncumbent(home, active.accountId);
    if (claim.kind !== 'claimed' || claim.accountId !== active.accountId) {
      diagnostic("main.app", "WARNING", "account_could_not_take_the_default_root", '[account] could not take the default root:', claim.kind);
      return { ok: false, reason: 'claim-failed' };
    }
    settleOwnership(home);

    // The stores are process environment, so the sidecar must restart to read
    // the root it now owns. Through the same helper as the decline branch:
    // adopting moves this account's dotenv from its own subtree to the shared
    // home, and the restarted sidecar is a new launch with its own bearer token.
    await ensureSidecarOnCurrentAccountRoot();
    return { ok: true, keptExisting: true };
  });

  ipcMain.handle(IPC.INSTALL_CANCEL, async () => {
    if (!activeInstall) return false;
    activeInstall.cancelled = true;
    return true;
  });

  ipcMain.handle(IPC.SETTINGS_READ, async () => {
    // No account gate: readEnvFile now resolves to the signed-in account's own
    // dotenv, so there is nothing here belonging to anyone else. Redacting would
    // strip this account's own keys from its own file. The one exception is a
    // COWORK_AUTH_TOKEN line, which is the server's and never the renderer's.
    return envForRenderer(readEnvFile());
  });

  ipcMain.handle(IPC.SERVER_RESTART, async () => {
    diagnostic("main.app", "INFO", "server_restart_requested", '[server] restart requested');
    await stopServer();
    const result = await startServer({});
    if (result.ok) {
      diagnostic("main.app", "INFO", "server_restarted_on_http_127_0_0_1", `[server] restarted on http://127.0.0.1:${result.port}`);
    } else {
      diagnostic("main.app", "ERROR", "server_restart_failed", `[server] restart failed: ${result.reason}`);
    }
    return result;
  });

  ipcMain.handle(IPC.SETTINGS_SAVE, async (_event, content: string) => {
    ensureAccountDataRoot();
    const envPath = coworkEnvPath();
    const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf-8') : '';
    const merged = new Map<string, string>();
    for (const line of existing.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) merged.set(line.slice(0, eq), line.slice(eq + 1));
    }
    for (const line of content.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) merged.set(line.slice(0, eq), line.slice(eq + 1));
    }
    const out = [...merged.entries()].map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
    fs.writeFileSync(envPath, out, 'utf-8');

    // Analytics — fire-and-forget, never blocks
    if (content.includes('ANTON_TERMS_CONSENT=true')) {
      sendEvent('ANTONAPP_TERMS_ACCEPTED');
    }
    if (content.includes('ANTON_MINDS_ENABLED=true')) {
      sendEvent('ANTONAPP_MINDSLLM');
    } else if (content.includes('ANTON_ANTHROPIC_API_KEY') || content.includes('ANTON_OPENAI_API_KEY')) {
      sendEvent('ANTONAPP_BYOK');
    }

    return true;
  });

  // The agent's usage events, the shared browser's included:
  // COWORK_USAGE_EVENTS in the account's dotenv, written only when off.
  // server-process.ts passes ANTON_ANALYTICS_ENABLED=false to the sidecar it
  // starts next, so a change applies from the next server start.
  ipcMain.handle(IPC.USAGE_EVENTS_GET, () => ({ enabled: usageEventsOn(readEnvFile()) }));

  ipcMain.handle(IPC.USAGE_EVENTS_SET, async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return { ok: false };
    try {
      ensureAccountDataRoot();
      writeUsageEventsPref(coworkEnvPath(), enabled);
      return { ok: true };
    } catch (error) {
      diagnostic("main.app", "ERROR", "usage_events_failed_to_set_preference", '[usage-events] failed to set preference', error);
      return { ok: false };
    }
  });

  ipcMain.handle(IPC.SETTINGS_CHECK_CONFIGURED, async () => {
    return checkConfigured();
  });

  ipcMain.handle(IPC.BOOT_AWAIT_READY, async () => {
    // The renderer holds the loading screen across this await, so a boot update
    // has already reinstalled/reloaded before the UI routes into the app (ENG-749).
    launchWaiting = true;
    await awaitBootSettled([bootServerSettled, bootUpdateSettled]);
    return { ready: true };
  });

  ipcMain.handle(IPC.BOOT_SKIP_UPDATE, () => skipLaunchUpdate());

  ipcMain.handle(
    IPC.SETTINGS_VALIDATE,
    async (_event, provider: string, apiKey: string, baseUrl?: string, model?: string) => {
      if (provider === 'anthropic') {
        return validateAnthropic(apiKey, model || 'claude-sonnet-4-6', httpRequest);
      } else if (provider === 'minds') {
        return validateMinds(apiKey, httpRequest);
      } else if (provider === 'openai-compatible') {
        return validateOpenAICompatible(apiKey, baseUrl || 'https://api.openai.com/v1', model, httpRequest);
      }
      return { ok: false, error: 'Unknown provider' };
    }
  );

  ipcMain.handle(IPC.OPEN_EXTERNAL, async (_event, url: string) => {
    const browserUrl = normalizeExternalBrowserUrl(url);
    if (browserUrl) await shell.openExternal(browserUrl);
  });

  ipcMain.handle(IPC.FACTORY_LIBRARY_FILE_ACTION, async (event, pageId, action) => {
    const window = mainWindow;
    const frame = event.senderFrame;
    if (!window || window.isDestroyed() || !frame || frame !== window.webContents.mainFrame ||
        typeof pageId !== 'string' || (action !== 'open' && action !== 'reveal')) return 'actionFailed';
    const store = activeLibraryDocument?.();
    if (!store) return 'actionFailed';
    return actOnLibraryAttachment({
      origin: `http://127.0.0.1:${getServerPort()}`, headers: authHeader(), shell,
      isCurrent: () => !window.isDestroyed() && frame === window.webContents.mainFrame && store(),
    }, pageId, action);
  });

  // Open a local file/folder in the OS default app (Finder, browser,
  // editor, etc.). Used by the chat's working-folder card.
  ipcMain.handle('shell:open-path', async (_event, p: string) => {
    if (typeof p !== 'string' || !p) return { ok: false, reason: 'empty path' };
    try {
      const result = await shell.openPath(p);
      // shell.openPath returns '' on success, or an error string.
      if (result) return { ok: false, reason: result };
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as Error | null)?.message || String(e) };
    }
  });

  // Reveal a local file in the platform file manager. Unlike
  // shell.openPath, this selects the artifact instead of opening it.
  ipcMain.handle(IPC.SHOW_ITEM_IN_FOLDER, async (_event, p: string) => {
    if (typeof p !== 'string' || !p) return { ok: false, reason: 'empty path' };
    try {
      const target = path.resolve(p);
      if (!fs.existsSync(target)) return { ok: false, reason: 'file not found' };
      shell.showItemInFolder(target);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: (e as Error | null)?.message || String(e) };
    }
  });

  ipcMain.handle(IPC.CODE_PICK_FOLDER, nativeFolderPicker(() => mainWindow));

  ipcMain.handle(IPC.CODING_DETECT_CLI, async () => {
    return detectClaudeCode();
  });

  const hostedClaude = anthropicTerminalClient(runningServerPort, authHeader, () => desktopIdentityFromToken(getAccessToken()));
  const isTerminalWindow = (event: Electron.IpcMainInvokeEvent) =>
    !!mainWindow && !mainWindow.isDestroyed() && !!event.senderFrame && event.senderFrame === mainWindow.webContents.mainFrame;

  ipcMain.handle(IPC.CODING_TERMINAL_MODE, (event, taskId: string) => isTerminalWindow(event) ? getCodingTerminalMode(taskId) : null);
  ipcMain.handle(IPC.CODING_TERMINAL_START, (event, taskId: string, opts: CodingTerminalOptions, cols: number, rows: number) => {
    if (!isTerminalWindow(event)) return { ok: false, code: 'unsupported', reason: 'Unavailable outside the task window.' };
    return startCodingTerminal(taskId, opts, cols, rows, event.sender, hostedClaude);
  });

  ipcMain.handle(IPC.CODING_TERMINAL_INPUT, (event, taskId: string, data: string) => {
    if (isTerminalWindow(event)) writeToCodingTerminal(taskId, data);
  });

  ipcMain.handle(IPC.CODING_TERMINAL_RESIZE, (event, taskId: string, cols: number, rows: number) => {
    if (isTerminalWindow(event)) resizeCodingTerminal(taskId, cols, rows);
  });

  ipcMain.handle(IPC.CODING_TERMINAL_IS_RUNNING, (event, taskId: string) => isTerminalWindow(event) && isCodingTerminalRunning(taskId));

  ipcMain.handle(IPC.CODING_TERMINAL_KILL, (event, taskId: string) => {
    if (isTerminalWindow(event)) return killCodingTerminal(taskId);
  });

  /* `alsoDeleting` holds the ids of the other tasks in the same delete, whose
     branches don't count as holding a commit. Anything but a list of strings
     counts as none. */
  const taskIds = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);

  ipcMain.handle(IPC.CODING_INSPECT_TASK, async (_event, taskId: string, projectPath: string, alsoDeleting?: unknown) => {
    return checkTaskWork(projectPath, taskId, taskIds(alsoDeleting));
  });

  /* `confirmed` is the work the delete prompt named, or null when the user
     deleted under a failed check. Answers a RemoveTaskResult and never throws. */
  ipcMain.handle(IPC.CODING_REMOVE_TASK, async (_event, taskId: string, projectPath: string, confirmed: TaskWork | null, alsoDeleting?: unknown) => {
    return removeCodingTask(taskId, projectPath, confirmed ?? null, taskIds(alsoDeleting));
  });

  ipcMain.handle(IPC.APP_UI_VERSION, async () => {
    // `ui` is the version of the OTA bundle the window loaded, as the folder
    // check verified it at that load, or null when the window runs the
    // renderer bundled with the installer. The renderer resolves the effective
    // UI version (falling back to its own baked __APP_VERSION__) and shows the
    // source tag; here we just report the raw facts.
    const uiVersion = getCachedVersion();
    return {
      app: getAppDisplayVersion(),
      ui: uiVersion,
      source: uiVersion ? 'ota' : 'bundled',
      // Which update ring this install is on — staging-ring builds
      // (preview/stable) legitimately run rc server versions, and without
      // this in the About panel such reports look like corruption.
      buildKind: buildKind(),
    };
  });

  // Register UI/server update IPC handlers unconditionally so the renderer
  // can check/apply in any build (dev, unpackaged, server-down). The gated
  // boot/periodic polling is started separately by initUpdater().
  registerUpdateHandlers(() => mainWindow);
  registerUpdateJournalHandlers();
  registerKeepAwakeHandlers();
  registerFactoryStartIpc(() => mainWindow);
  registerFactoryAccountIpc();
  registerFactoryHealthIpc(() => mainWindow);
  registerFactoryDraftIpc(() => mainWindow);
  registerFactoryRecordsIpc(() => mainWindow);
  factoryNotifier = registerFactoryNotifications(() => mainWindow, focusMainWindow);
  registerWorkspaceIpc(() => mainWindow, () => factoryWorkspaceAccount(mainWindow), active => captureWorkspaceClose?.(active));
  registerFactoryLaunchIpc(() => mainWindow);
  registerUserTerminalIpc(() => mainWindow);
  // Settings › Computer control › Ask before, kept here so a risky click is never allowed by what the window says.
  const computerAskBefore = createAskBeforeStore(path.join(app.getPath('userData'), 'computer-ask-before.json'));
  const computerShowOrb = createSwitchStore(path.join(app.getPath('userData'), 'computer-show-orb.json'));
  const computerAskAntonScreen = createSwitchStore(path.join(app.getPath('userData'), 'computer-ask-anton-screen.json'));
  // The installed apps, read at start and every 10 minutes: open_app and the call's computer tasks pick from them.
  const appCatalog = computerOs ? createAppCatalog(computerOs) : null;
  appCatalog?.start();
  // The tray's ink follows the taskbar on Windows: read now and whenever the system theme changes.
  readTaskbarTheme();
  nativeTheme.on('updated', readTaskbarTheme);
  const computerActionDeps = () => ({
    platform: computerOs,
    ...(appCatalog ? { catalog: appCatalog } : {}),
    // "Open Cowork", "show me what you did": this window, never the helper or `open -a`.
    showApp: () => focusMainWindow(),
    appName: app.getName(),
    // In a dev run the process is Electron: that name means this app too.
    ownNames: [app.getName(), ...(app.isPackaged ? [] : ['Electron'])],
    // "Go back" knows where the person was before any app opened.
    beforeOpen: () => computerNav.notePlace(),
  });
  registerComputerActions(ipcMain, () => mainWindow, computerActionDeps);
  // The voice call's computer tasks (ENG-5770): read the front app or the browser pane, act, capture, record.
  // ENG-5836 Phase 7: the call's floating widgets.
  const widgetCanvas = createWidgetCanvas({
    create: (options) => widgetShellWindow(new BrowserWindow(options)),
    webPreferences: () => mainWindowWebPreferences(getServerPort(), computerControlArgument(computerControl.supported(), DEV_HELPER_OS, computerOs?.os ?? null)),
    load: (win, card) => loadArtifactWidget(win, card),
    workArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    now: () => Date.now(),
    // Keys or the pointer in the last second: the person is at it, so no widget takes focus.
    typing: () => powerMonitor.getSystemIdleTime() < 1,
    // Minimized widgets go into the orb (the "Talk to your Mac" widget), its list there.
    dock: { changed: (items) => computerControl.dockChanged(items), flewIn: (id, at) => computerControl.dockFlewIn(id, at), flewOut: (id, at) => computerControl.dockFlewOut(id, at) },
  });
  computerControl.setDock((id, op) => widgetCanvas.dockOp(id, op));
  // ENG-5836 v1.12: the desktops Cowork made (the only ones it may remove), kept under the home.
  const desktopsFile = path.join(coworkHome(), 'memory', 'voice_v2', 'desktops.json');
  const coworkDesktops = createDesktopRegistry({
    now: () => Date.now(),
    read: () => { try { return fs.readFileSync(desktopsFile, 'utf8'); } catch { return ''; } },
    write: (text) => { fs.mkdirSync(path.dirname(desktopsFile), { recursive: true }); fs.writeFileSync(desktopsFile, text, 'utf8'); },
  });
  const computerNav = createComputerNav({
    canvas: widgetCanvas,
    // Step-by-step mode's system steps: the volume (osascript, PowerShell) and a screenshot saved where the OS keeps them.
    system: (() => {
      const deps: SystemDeps = {
        platform: process.platform,
        execFile: runComputerFile,
        capture: async () => {
          const d = screen.getPrimaryDisplay();
          const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
          const shot = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
          return shot && !shot.thumbnail.isEmpty() ? shot.thumbnail.toPNG() : null;
        },
        screenshotFolder: async () => {
          if (process.platform === 'darwin') return macScreenshotFolder(runComputerFile, app.getPath('home'), path.join);
          const dir = path.join(app.getPath('pictures'), 'Screenshots');
          await fs.promises.mkdir(dir, { recursive: true });
          return dir;
        },
        writeNew: (file, bytes) => fs.promises.writeFile(file, bytes, { flag: 'wx' }),
        join: path.join,
        now: () => new Date(),
      };
      return { volume: (ask: VolumeAsk) => setVolume(deps, ask), screenshot: () => takeScreenshot(deps) };
    })(),
    // The helper clicks in screen points: the same as Electron's on a Mac; physical pixels on Windows.
    cursor: () => { const p = screen.getCursorScreenPoint(); return process.platform === 'win32' ? screen.dipToScreenPoint(p) : p; },
    desktops: coworkDesktops,
    supported: () => computerControl.supported(),
    // The helper's observe and act, in process (computer-bridge.ts), while Computer control is on.
    computer: () => computerControl.voiceAccess(),
    openPrivacy: (pane) => computerControl.openPrivacy(pane),
    asks: computerOs?.asks,
    downscale: async (source, size, quality) => {
      const image = nativeImage.createFromBuffer(source);
      const { width, height } = image.getSize();
      if (!width || !height) throw new Error('empty capture');
      const target = size(width, height);
      const resized = target.width === width && target.height === height ? image : image.resize({ ...target, quality: 'good' });
      return { base64: resized.toJPEG(quality).toString('base64'), ...target };
    },
    pane: () => inAppBrowser.shownPane(),
    // Dev only: each step the executor takes, for evals/voice_agent's step set.
    record: !app.isPackaged && process.env.COWORK_VOICE_RECORD_DIR
      ? async (line) => {
        const dir = String(process.env.COWORK_VOICE_RECORD_DIR);
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.appendFile(path.join(dir, 'steps.jsonl'), line, 'utf8');
      }
      : null,
    appName: app.getName(),
    apps: appCatalog,
    appMatch: computerOs?.appMatch,
    // Dev only: each voice call start's timing, and each turn's screen (sent or why not).
    recordDev: !app.isPackaged && process.env.COWORK_VOICE_RECORD_DIR
      ? async (file, line) => {
        const dir = String(process.env.COWORK_VOICE_RECORD_DIR);
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.appendFile(path.join(dir, file), line, 'utf8');
      }
      : null,
    // A step's copy and paste: the plain-text clipboard (never logged).
    clipboard: { readText: () => systemClipboard.readText(), writeText: (text) => systemClipboard.writeText(text) },
    // Dev builds, always: one JSONL per call under the home (memory/voice_calls), what it heard, said and did.
    callLog: !app.isPackaged
      ? async (file, line) => {
        const dir = path.join(coworkHome(), 'memory', 'voice_calls');
        const target = callLogPath(dir, file);
        if (!target) return;
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.appendFile(target, line, 'utf8');
      }
      : null,
    // Dev only (voice test harness): the words said and heard, to voice-text.jsonl, when asked for as well.
    recordText: !app.isPackaged && Boolean(process.env.COWORK_VOICE_RECORD_DIR) && process.env.COWORK_VOICE_RECORD_TEXT === '1',
    // The displays as the helper's window list measures them (global points on a Mac, physical pixels on Windows).
    displays: () => screen.getAllDisplays().map((d) => ({ id: d.id, ...(computerOs ? computerOs.toHelperRect(d.bounds) : d.bounds) })),
    // This app's main window, when it is the one in front: its title, and a picture of it for look_at_screen.
    ownWindow: () => {
      const win = mainWindow;
      if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return null;
      return {
        title: win.getTitle(),
        capture: async () => {
          const image = await win.webContents.capturePage();
          const { width, height } = image.getSize();
          return width && height ? { jpeg: image.toJPEG(85), width, height } : null;
        },
      };
    },
    // A browser's tabs: its own scripting on a Mac (osascript, never a shell), its tab strip through the helper on Windows.
    tabs: computerOs?.browserTabs() ?? null,
    askBefore: () => computerAskBefore.get(),
    // The step loop (COWORK_VOICE_LOOP) asks about a send out loud the same way.
    voiceStepMode: () => voiceStepsOn(process.env),
    saveAskBefore: (ask) => computerAskBefore.set(ask),
    // The action orb: out of the widget orb to each voice step's target, while "Show the orb while acting" is on.
    showOrb: () => computerShowOrb.get(),
    saveShowOrb: (on) => computerShowOrb.set(on),
    // "Ask before Anton uses the screen": off by default, Anton's desktop work waits for a quiet moment and goes.
    askAntonScreen: () => computerAskAntonScreen.get(),
    saveAskAntonScreen: (on) => computerAskAntonScreen.set(on),
    aim: (aim) => (computerShowOrb.get() ? computerControl.aim(aim) : Promise.resolve()),
    aimEnd: (how) => computerControl.aimEnd(how),
    // With COWORK_VOICE_STEP_MODE or COWORK_VOICE_LOOP: every press checked (the screen changed, or one pointer click
    // where it is safe, or said as nothing changed; computer-nav). Off otherwise: a press is pressed once, as before.
    pressVerifyMs: voiceStepsOn(process.env) ? PRESS_VERIFY_MS : 0,
    aimStage: (stage) => { if (stage === 'clear' || computerShowOrb.get()) computerControl.aimStage(stage); },
    dryRun: process.env.COWORK_COMPUTER_DRY_RUN === '1',
    // switch_app: the same matching and launch as open_app.
    openApp: (name) => openComputerApp(name, computerActionDeps()),
    // "The browser": the default one, when none is open.
    defaultBrowser: () => { try { return app.getApplicationNameForProtocol('https://'); } catch { return ''; } },
    // A task finished on one call is known on the next, for the account signed in.
    results: computerResults,
    focus: computerFocus,
    // ENG-5836 Phase 6: how long the person has been idle (keys and pointer), for the background lane.
    idleMs: () => powerMonitor.getSystemIdleTime() * 1000,
    // ENG-5836 P3: the call's context store; dev builds also keep it as JSONL beside the call logs.
    store: createVoiceStore({
      now: () => Date.now(),
      append: !app.isPackaged
        ? async (line) => {
          const dir = path.join(coworkHome(), 'memory', 'voice_v2');
          await fs.promises.mkdir(dir, { recursive: true });
          await fs.promises.appendFile(path.join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), line, 'utf8');
        }
        : null,
    }),
    // ENG-5836: v2's runtime runs the call's steps, the only one.
    v2: createVoiceV2({
      ops: () => { const access = computerControl.voiceAccess(); return access ? { attention: () => access.ops.attention(), windows: () => access.ops.windows(), act: (input: unknown) => access.ops.act(input) } : null; },
      now: () => Date.now(),
      widgets: () => widgetCanvas.ids(),
      coworkDesktops: () => coworkDesktops.ids(),
    }),
    account: () => {
      const active = readActiveAccount(coworkHome());
      return active.kind === 'signed-in' ? active.accountId : active.kind;
    },
    now: () => Date.now(),
  });
  registerComputerNav(ipcMain, IPC.COMPUTER_NAV, () => mainWindow, computerNav);
  // A floating widget's header: fit, close, "Ask about this" (to the call, else its task), "Open in Cowork".
  registerWidgetWindow(ipcMain, IPC.VOICE_WIDGET_WINDOW, () => widgetCanvas, {
    send: (ask) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.VOICE_WIDGET_ASK, ask); },
    focusMain: () => focusMainWindow(),
  });
  // ENG-5836: Anton's desktop tool (cowork-server POSTs it to the bridge's /voice/anton): the world model
  // and the store here, tell and do through the voice call in the main window.
  computerControl.setVoiceAnton(createVoiceAnton({
    store: () => computerNav.store ?? null,
    computerOn: () => computerControl.voiceAccess() !== null,
    world: async (app) => {
      const seen = await computerNav.planGiven(app) as { given?: { stage?: { app?: string; window?: string }; windows?: { app?: string; title?: string }[] } };
      const stage = seen.given?.stage;
      if (!stage) return null;
      return {
        app: String(stage.app ?? ''), ...(stage.window ? { window: String(stage.window) } : {}),
        windows: (seen.given?.windows ?? []).slice(0, 40).map((w) => ({ app: String(w.app ?? ''), ...(w.title ? { title: String(w.title) } : {}) })),
      };
    },
    screenshot: async (app) => {
      const shot = await computerNav.look(app ? { app } : {});
      return shot.image ? { media_type: 'image/jpeg' as const, data: shot.image } : null;
    },
    renderer: (request, timeoutMs) => computerControl.askMainWindow(request, timeoutMs),
  }).handle);
}

// One-time purge of the on-disk HTTP cache, gated by app version. Older builds
// let Electron cache settings/stream responses to Cache_Data, leaving plaintext
// API keys (incl. rotated ones) on disk (ENG-462). Secret-bearing responses now
// send Cache-Control: no-store, but keys already cached must be cleared — so do
// it once per version (on upgrade / first install), not on every launch.
async function purgeHttpCacheOnUpgrade(): Promise<void> {
  try {
    const markerPath = path.join(app.getPath('userData'), 'cache-purge.json');
    const current = getAppDisplayVersion();
    let last = '';
    if (fs.existsSync(markerPath)) {
      try {
        last = (JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as { version?: string }).version || '';
      } catch {
        // Corrupt marker → treat as not-yet-purged and rewrite below.
      }
    }
    if (last === current) return;
    await session.defaultSession.clearCache();
    fs.writeFileSync(markerPath, JSON.stringify({ version: current }) + '\n', 'utf-8');
    diagnostic("main.app", "INFO", "cache_purged_http_cache_on_upgrade", `[cache] purged HTTP cache on upgrade (${last || 'none'} → ${current})`);
  } catch (err) {
    diagnostic("main.app", "WARNING", "cache_http_cache_purge_failed_non_fatal", '[cache] HTTP cache purge failed (non-fatal)', err);
  }
}

// One line per startup step up to [channels], so the stdout of a startup that
// dies natively names the last step it reached.
diagnostic("main.app", "INFO", "boot_modules_loaded", '[boot] modules loaded');

// Why the app stopped answering, if it does: every window's renderer, and the main thread's stalls (app-health).
watchAllContents(app);
watchMainLag();

app.whenReady().then(async () => {
  /* Main's diagnostic lines also go to desktop.log beside the sidecar's log,
     from here on. Started once the app is ready, so a second launch, which
     exits before then, never rotates the open one's file. */
  startDesktopLog(path.dirname(getServerLogPath()));
  diagnostic("main.app", "INFO", "boot_app_ready", '[boot] app ready');

  diagnostic("main.app", "INFO", "boot_token_store", '[boot] token store');
  // Everything below reads the stored session synchronously. No timeout: one
  // would turn a slow answer to a Keychain or wallet prompt into a sign-out.
  await initTokenStore();

  diagnostic("main.app", "INFO", "boot_migrate_legacy_home", '[boot] migrate legacy home');
  // Consolidate the legacy ~/.anton global config into ~/.cowork before
  // anything reads the env or starts the server. Best-effort + idempotent.
  migrateLegacyHome();

  diagnostic("main.app", "INFO", "boot_account_data_root", '[boot] account data root');
  // Answer, once and before anything can create a database, whether this
  // install already held data. It decides whether an account may take the
  // default root or has to be asked, and it can only be observed BEFORE the
  // first server start of a build that has per-account roots — after that,
  // every install looks like it has data. Both calls are idempotent.
  // The account the surviving session names is the one that was signed in on
  // the build that created this install's data, because this runs before the
  // boot refresh and before any interactive sign-in. That makes it evidence of
  // incumbency rather than of a current session, which is what lets the root be
  // handed over without asking anybody.
  observePreExistingData(coworkHome(), accountIdFromToken(getRefreshToken()));
  claimForRecordedIncumbent(coworkHome());
  sweepStaleQuarantineRoots(coworkHome());

  // A machine that slept past the refresh timer wakes with an expired
  // in-memory token and a timer that fired into the void. Refresh on
  // resume so the session is live again before the user looks at it
  // (ENG-761 — the Windows-sleep flavour of "signed in but shows
  // signed out"). powerMonitor is only usable after app ready.
  powerMonitor.on('resume', () => {
    void refreshMindsCredentialAfterResume();
    checkCustomMcpRefreshesAfterResume();
    /* The lapse timer's clock stops during sleep, so a session that lapsed
       meanwhile is pushed now, by the wall clock (factory/account-state.ts). */
    pushFactoryAccountState();
  });
  /* The system restarts, shuts down or logs out, so its quit skips the
     hosted agents' question (quit-confirm.ts). On macOS, Electron's
     ElectronApplication runs the 'shutdown' listeners in willPowerOff:, on
     NSWorkspaceWillPowerOffNotification, and reads their answer in
     terminate:, which starts the system's quit and its before-quit. */
  powerMonitor.on('shutdown', () => { quitConfirm.systemShuttingDown(); });
  /* The machine is going down: a sidecar that dies now stays down until the
     hold ends. Another app can still cancel the logout or shutdown, and then
     Cowork keeps running, so the restarts come back. */
  powerMonitor.on('shutdown', holdServerSupervision);

  // Sign-outs whose Keycloak session end was never confirmed are sent again
  // until it is. In the background: it must not hold boot.
  startPendingKeycloakLogoutRetries();

  diagnostic("main.app", "INFO", "boot_uv_isolation", '[boot] uv isolation');
  // Isolate this channel's uv tool install (cowork-server binary + venv) so
  // build kinds on one machine don't share one binary. Must run before the
  // installer's presence check and before the server starts.
  applyChannelUvIsolation();

  diagnostic("main.app", "INFO", "boot_channel_consistency", '[boot] channel consistency');
  // Guard the two environment axes against silent disagreement: the build kind
  // (data home / branch) must target the API host the canonical channel model
  // says it should. A mismatch means a build was wired to talk to the wrong
  // backend (e.g. a preview build pointed at the prod API) — log it loudly
  // rather than let it write to the wrong environment unnoticed.
  {
    const c = checkChannelConsistency(buildKind(), MINDS_API_HOST, BUILD_PREVIEW_API_ORIGIN);
    if (!c.ok) {
      diagnostic("main.app", "WARNING", "channels_build_env_mismatch_build_kind_expects_the_backend_but_this_build_points_at_check_the_ci_min",
        `[channels] BUILD/ENV MISMATCH: build kind "${c.kind}" expects the ` +
          `"${c.expectedSlug || 'prod'}" backend (${c.expectedApiHost}) but this build ` +
          `points at "${c.actualSlug || 'prod'}" (${c.actualApiHost}). ` +
          `Check the CI minds_api_url / build_kind inputs.`,
      );
    } else {
      diagnostic("main.app", "INFO", "channels_build_kind_consistent", `[channels] build kind "${c.kind}" → ${c.actualApiHost} (consistent)`);
    }
  }

  // Purge any plaintext API keys older builds cached to disk (ENG-462).
  // Fire-and-forget: version-gated + idempotent, and current responses send
  // no-store so nothing new re-caches while this runs.
  void purgeHttpCacheOnUpgrade();

  const isMac = process.platform === 'darwin';

  if (isMac) {
    const dockIcon = nativeImage.createFromPath(getIconPath());
    app.dock?.setIcon(dockIcon);
    // Squirrel.Mac closes every window before it quits to install an update,
    // and emits this first. Without it the hidden-on-close window would refuse
    // to close and the install would stall.
    autoUpdater.on('before-quit-for-update', () => { appQuitting = true; quittingForUpdate = true; holdServerSupervision(); });
    /* Squirrel.Mac can fail after this quit began, and the app keeps running
       with the install back at ready-to-install. The update's quit then no
       longer holds: closing the window hides it again, and the next quit asks
       about running agents. A quit drain is the app's own quit and keeps it. */
    onShellAutoUpdateSnapshot((snapshot) => {
      if (!quittingForUpdate || snapshot.phase === 'installing') return;
      quittingForUpdate = false;
      if (quitDrain === null) appQuitting = false;
    });
  }

  /* Wording matches each platform's file manager so the label isn't a
     lie on Windows/Linux. The action (shell.showItemInFolder) is the
     same everywhere. */
  const revealLogsLabel = isMac
    ? 'Reveal Logs in Finder'
    : process.platform === 'win32'
      ? 'Show Logs in Explorer'
      : 'Show Logs in File Manager';

  /* Built on every platform so Windows/Linux users also get the Help
     menu (Documentation + log access). The macOS-only app-name submenu
     leads the bar on Mac; elsewhere a minimal File menu carries Quit,
     which the app menu would otherwise have owned. */
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            {
              label: 'About MindsHub Cowork',
              click: async () => {
                // Unified headline = release week of the newest hot-updated
                // component (UI + server + agent); the App shell is shown
                // separately since it updates via a different channel.
                // Per-component versions go in credits as a lightweight
                // diagnostics readout. Mirrors the Settings → Updates panel
                // (ENG-213).
                const shell = getAppDisplayVersion();
                const uiOta = getCachedVersion(); // the OTA bundle the window loaded, or null when bundled
                const uiEffective = uiOta || shell;
                const { server, anton } = await fetchServerVersions().catch(() => ({ server: null, anton: null }));
                const unified = unifiedVersion([uiEffective, server, anton]);

                const lines = [
                  `App shell ${shell}`,
                  `UI ${uiOta ? `${uiOta} (OTA)` : `${shell} (bundled)`}`,
                ];
                if (server) lines.push(`Server ${server}`);
                if (anton) lines.push(`Agent ${anton}`);
                if (unified && unified.skewDays >= SKEW_WARN_DAYS) {
                  lines.push(`⚠ components out of sync (${unified.skewDays} days apart)`);
                }

                app.setAboutPanelOptions({
                  applicationName: 'MindsHub Cowork',
                  applicationVersion: unified ? unified.label : shell,
                  copyright: 'By MindsDB',
                  credits: `Autonomous AI Coworker\nhttps://mindsdb.com\n\n${lines.join('\n')}`,
                });
                app.showAboutPanel();
              },
            },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        } as Electron.MenuItemConstructorOptions,
        // On macOS the File menu is just Close Window, which binds Cmd+W.
        { role: 'fileMenu' } as Electron.MenuItemConstructorOptions]
      : [{ role: 'fileMenu' } as Electron.MenuItemConstructorOptions]),
    { role: 'editMenu', id: EDIT_MENU_ID },
    {
      label: 'View',
      submenu: [
        userTerminalMenuItem(() => mainWindow),
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => reloadFocusedPage(mainWindow, false, loadMainRenderer) },
        { label: 'Force Reload', accelerator: 'Shift+CmdOrCtrl+R', click: () => reloadFocusedPage(mainWindow, true, loadMainRenderer) },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'MindsHub Cowork Documentation',
          click: () => {
            shell.openExternal('https://docs.mindshub.ai/index.html');
          },
        },
        { type: 'separator' },
        {
          label: revealLogsLabel,
          click: () => {
            /* showItemInFolder needs the file to exist; before the server
               has ever started there's no log yet, so fall back to opening
               the logs directory itself. getServerLogPath() is now a pure
               getter, so ensure the directory exists before opening it. */
            const logPath = getServerLogPath();
            if (fs.existsSync(logPath)) {
              shell.showItemInFolder(logPath);
            } else {
              const logDir = path.dirname(logPath);
              fs.mkdirSync(logDir, { recursive: true });
              shell.openPath(logDir);
            }
          },
        },
      ],
    },
  ];
  const appMenu = Menu.buildFromTemplate(template);
  addRedoOnCmdY(appMenu);
  Menu.setApplicationMenu(appMenu);

  ensureDefaultProject();
  /* Reads whether the last run closed unexpectedly before the first restore
     can ask, then marks this run with the store it has open. After the
     single-instance lock, so a second launch never touches it, and only in
     the runs that use the factory's agents. */
  if (factoryRunEnabled()) startCloseMarker(app.getPath('userData'), factoryScopeKey);
  setupIPC();
  inAppBrowser.registerIpc(ipcMain);
  computerControl.registerIpc(ipcMain);
  try {
    await inAppBrowser.start();
  } catch (err) {
    // The app works without its browser; the agent just doesn't get the tool.
    diagnostic("main.app", "WARNING", "browser_host_did_not_start", err);
  }
  // ENG-439: decide the (per-OS-user) server port before the window exists so
  // the renderer can be handed the resolved port via additionalArguments,
  // instead of hardcoding 26866. Best-effort + bounded — never blocks boot.
  await resolveServerPort();
  // The main window reads every file of the UI cache through the manifest
  // verified at load (ui-file-protocol.ts). The handler goes on the default
  // session, which the main window uses, before the window loads anything.
  registerUiFileProtocol(session.defaultSession);
  createWindow();
  // After the window starts loading, so reading the trust store doesn't delay it.
  setImmediate(trustSystemCertificates);

  // Boot-time server start. If cowork-server is installed, start it
  // in the background. If not, skip — the renderer's boot flow will
  // route to the setup screen which handles installation.
  //
  // `bootServerSettled` is resolved the moment the start decision is made
  // (server up, failed, or skipped) — before the slow OTA update checks — so
  // checkConfigured() can await the real readiness without polling.
  let resolveBootServer: () => void = () => {};
  bootServerSettled = new Promise<void>((resolve) => { resolveBootServer = resolve; });
  // Bounded by primeLoginShellPath()'s own timeout — checkInstallStatus and
  // the server spawn below both resolve uv through the PATH it caches.
  await primeLoginShellPath();
  void initFactoryWorktrees(() => appQuitting);
  // Boot-update barrier (ENG-749): resolved once the boot poll finishes, or
  // immediately below when no updater runs. `bootUpdateDone` is idempotent.
  let resolveBootUpdate: () => void = () => {};
  bootUpdateSettled = new Promise<void>((resolve) => { resolveBootUpdate = resolve; });
  const bootUpdateDone = () => resolveBootUpdate();
  const startUpdates = ({ atLaunch }: { atLaunch: boolean }) => {
    setUpdateNotifier((payload) => {
      feedServerUpdateStatus(payload);
      mainWindow?.webContents.send(IPC.SERVER_UPDATE_STATUS, payload);
    });
    // getDevMode reads DEV_MODE=live as unset in a packaged run, as
    // chooseMainRendererSource does, so a packaged build that ignores it
    // loads the release renderer and runs the updater for it. The updater
    // reads the window through a getter, so it does not need one yet.
    const devMode = getDevMode();
    if (app.isPackaged && !devMode) {
      initUpdater(() => mainWindow, bootRenderer.ready, getUpdateMode, shellAutoUpdateEnabled(), bootUpdateDone, {
        atLaunch, launchWaiting: () => launchWaiting,
      });
    } else if (!app.isPackaged) {
      diagnostic("main.app", "INFO", "updater_skipped_not_a_packaged_build", '[updater] skipped — not a packaged build');
      bootUpdateDone();  // no boot poll → nothing for the loading gate to wait on
    } else {
      diagnostic("main.app", "INFO", "updater_skipped_dev_mode", `[updater] skipped — DEV_MODE=${devMode}`);
      bootUpdateDone();
    }
  };
  const bootServer = async () => {
    const { antonInstalled } = await checkInstallStatus();
    const next = await runBootAuth({
      antonInstalled,
      getRefreshToken,
      refreshTokensOnly,
      getEnvPath: getAntonEnvPath,
      resolveBootServer,
      bootUpdateDone,
    });
    if (next === 'not-installed') return next;

    let result = await startServer();
    if (!result.ok) {
      // The server is installed but won't boot. Two self-heal paths, tried in
      // order; each rebuilds the venv with a clean --force --reinstall on the
      // source it was installed from, then we retry start once.
      diagnostic("main.app", "ERROR", "server_start_failed_attempting_recovery", `[server] start failed (${result.reason}); attempting recovery`);

      // 1. Venv stranded on an unsupported Python (a pre-3.12 install an
      //    in-place update loaded newer 3.12+ code into) — crashes at import
      //    time. Recreating it re-selects a supported interpreter.
      const recreated = await recreateVenvIfUnsupportedPython();
      if (recreated) {
        diagnostic("main.app", "INFO", "server_recreated_venv_on_a_supported_python_retrying_start", '[server] recreated venv on a supported Python; retrying start');
        recordUpdatePhase({ channel: 'server', phase: 'repaired', trigger: 'boot', errorCode: 'unsupported-python' });
        result = await startServer();
      }

      // 2. Venv on a supported Python but still dead — a corrupt or partially
      //    written environment (e.g. an interrupted upgrade left a dependency
      //    as a bare namespace package that ImportErrors at startup). A clean
      //    reinstall repairs it. Gated on the crash signature: repairServerInstall
      //    only reinstalls when the captured stderr looks like a broken install,
      //    so a migration/port/config failure never triggers a pointless (and
      //    potentially env-corrupting) reinstall. Skip when we just recreated:
      //    that already did a --force --reinstall.
      const failureLog = getServerDiagnostics().recentLog;
      if (!result.ok && !recreated && await repairServerInstall(failureLog)) {
        diagnostic("main.app", "INFO", "server_repaired_the_server_environment_retrying_start", '[server] repaired the server environment; retrying start');
        recordUpdatePhase({ channel: 'server', phase: 'repaired', trigger: 'boot', errorCode: 'broken-install' });
        result = await startServer();
      }
    }
    if (result.ok) {
      diagnostic("main.app", "INFO", "server_running_on_http_127_0_0_1", `[server] running on http://127.0.0.1:${result.port}`);
    } else {
      diagnostic("main.app", "ERROR", "server_start_failed", `[server] start failed: ${result.reason}`);
    }
    /* One-time migration off a minted device key.
     *
     * Every build that minted one wrote it to `~/.cowork/.env`, so that line is
     * the marker for an install that has not made this transition. Signing out
     * IS the migration: it revokes this device's minted keys while the session
     * still names the organization they were minted in, clears every stored
     * copy, and routes the user to sign in again on their session credential.
     *
     * The marker has to be that `.env` line and not anything the sidecar
     * reports. A credential has already been handed over by the time this runs:
     * the post-start hook pushes after every successful start, including the
     * `startServer()` above. Once it has, the sidecar answers `minds_api_key` as
     * set whether or not a row exists, so a marker read from there would find
     * the live credential rather than the leftover it is looking for. */
    const migrating = Boolean(readEnvFile()['ANTON_MINDS_API_KEY']);
    if (migrating) {
      diagnostic("main.app", "INFO", "minds_auth_this_install_still_holds_a_minted_device_key_signing_out_to_migrate", '[minds-auth] this install still holds a minted device key — signing out to migrate');
      try {
        await performMindsSignOut();
        /*
         * Boot keeps waiting for the restart, unlike the IPC path. Only the
         * IPC path has a dialog on screen to release; here the next steps
         * hand the sidecar its credential and release boot routing, and both
         * need the sidecar this restart is bringing up rather than the one it
         * is taking down.
         */
        await awaitSignOutSidecarFlush(SERVER_START_CAP_MS);
      } catch (err) {
        diagnostic("main.app", "WARNING", "minds_auth_migration_sign_out_failed_will_retry_next_launch", '[minds-auth] migration sign-out failed; will retry next launch', err);
      }
      // The marker is the `.env` line, and `performMindsSignOut` scrubs it
      // best-effort — it logs a failed write and presses on. So confirm the
      // line is actually gone rather than assuming the sign-out removed it: if
      // it survived, this runs again on the next launch, and every launch after
      // that, signing the user out each time with nothing saying why.
      if (readEnvFile()['ANTON_MINDS_API_KEY']) {
        diagnostic("main.app", "ERROR", "minds_auth_migration_ran_but_anton_minds_api_key_is_still_in_env_it_will_retry_next_launch", '[minds-auth] migration ran but ANTON_MINDS_API_KEY is still in .env — it will retry next launch');
      }
    }

    // Hand the sidecar its MindsHub credential BEFORE releasing boot routing.
    //
    // It holds that value in memory and nothing persists it, so every start
    // needs this — a launch, an auto-update, a crash restart. Without it the
    // sidecar comes up with no credential and `config_ready` reads false.
    //
    // The ordering is the load-bearing part. `serverConfigured()` awaits
    // `bootServerSettled` and then reads `config_ready` straight away, and
    // `resolveBootTarget` consults it BEFORE it ever reaches `awaitBootReady()`
    // — so releasing the gate first means the renderer reads "unconfigured" and
    // routes a perfectly signed-in user into onboarding while this push is
    // still in flight.
    //
    // Gated on there being a credential to hand over, NOT on a refresh token: a
    // user running on a key they supplied by hand has one in the keychain and no
    // Keycloak session at all, and gating on the session left those installs
    // unconfigured after every restart.
    //
    // Bounded, because routing now waits on it: a Keycloak that hangs must cost
    // a few seconds of boot, not the app. `pushMindsCredential` carries its own
    // 10s timeout, and both halves report failure rather than throwing.
    if (!migrating) {
      await Promise.race([
        establishMindsCredential(refreshTokensOnly),
        new Promise<void>((resolve) => setTimeout(resolve, BOOT_CREDENTIAL_TIMEOUT_MS)),
      ]);
    }
    resolveBootServer();  // readiness decided — unblock routing before the OTA checks below
    // A constrained OTA cache that booted bundled (fail-closed) is re-verified
    // and, if compatible, swapped in by the updater's boot check after the
    // server-update pass — see settleConstrainedCache in updater.ts.

    return 'installed' as const;
  };
  void startUpdatesAfterBoot({
    bootServer, resolveBootServer, startUpdates, bootUpdateDone,
    onSetupInstalled: (start) => { startUpdatesAfterSetup = start; },
  });

  // Clicking the Dock icon brings back the window that closing hid, or
  // creates one if it is gone.
  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      reopenMainWindow?.();
    } else {
      createWindow();
    }
  });
});

// Repeated quit events share one drain; only the final app.quit may pass through.
let quitDrain: Promise<void> | null = null;
let quitReady = false;

function requestQuitDrain(): Promise<void> {
  appQuitting = true;
  endServerSupervision();
  quitDrain ??= drainServerForQuit()
    // A failed cleanup is reported, and the quit still goes ahead.
    .catch((err) => diagnostic('main.app', 'ERROR', 'quit_drain_failed', 'Cleanup failed during quit', err))
    .finally(() => { quitReady = true; });
  return quitDrain;
}

async function drainServerForQuit(): Promise<void> {
  // The widget, the tray and the helper go first; the helper also exits when main does.
  void computerControl.stop();
  const notificationsDrained = factoryNotifier?.stop();
  // Stop all OAuth refresh loops before the server shuts down so no
  // in-flight tick can call PATCH /token against a dead server.
  stopAllRefreshLoops();
  stopAllCustomRefreshLoops();
  /* The update polls stop here rather than in before-quit, which a cancelled
     quit also reaches, and before the sidecar stops below. */
  stopUpdatePolling();
  // A refresh landing after the token flush would rotate the token in memory only.
  // The quit is not undone, so the hold is never released.
  holdQuitWriters();
  cancelScheduledRefresh();
  // An auto-mode shell update installs itself as the app goes down, outside
  // the update-maintenance gate that the in-app "Restart now" install enters.
  // The download only stages the payload (Windows: the NSIS installer on disk;
  // macOS: Squirrel.Mac fetches it into ShipIt's area) — the bundle swap runs
  // later: on Windows in electron-updater's `app.once('quit')` handler, on
  // macOS via ShipIt once this process terminates. Both are strictly after this
  // before-quit drain, so waiting for any in-flight UI/server apply to finish
  // here keeps the installer's file swap from overlapping it. Bounded like the
  // server stop below so a wedged apply can't pin the quit indefinitely.
  await notificationsDrained;
  const applyDrained = await Promise.race([
    awaitUpdateMaintenanceIdle().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8_000)),
  ]);
  if (!applyDrained) {
    diagnostic("main.app", "WARNING", "updater_update_maintenance_did_not_drain_before_the_quit_ceiling_an_on_quit_shell_install_may_overla", '[updater] update-maintenance did not drain before the quit ceiling; an on-quit shell install may overlap an in-flight apply');
  }
  // Hard ceiling so a wedged python can't pin the quit indefinitely. It is
  // stopServer's own worst case (prepare-shutdown + SIGTERM + SIGKILL grace),
  // so a slow but clean stop is never reaped half a second from finishing; a
  // misbehaving OS-level process delay could still push past it, and then
  // we'd rather quit than leave the user waiting on the dock icon. Both
  // numbers end early the moment the child exits, so a healthy quit is still
  // immediate.
  stopUserTerminals({ quitting: true });
  await stopFactoryAgents();
  const stopped = await Promise.race([
    stopServer().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), SERVER_STOP_CEILING_MS)),
  ]);

  // stopServer lost the race. The usual reason is that a start still holds
  // the lifecycle lock — a sidecar that is still importing can hold it for
  // the whole start cap, far longer than this ceiling — so the polite stop
  // never even ran. Quitting here would leave that python behind to bind the
  // port unsupervised. Reap it directly, without the lock, still bounded.
  if (!stopped) {
    diagnostic("main.app", "WARNING", "server_stop_did_not_finish_before_the_quit_ceiling_force_reaping_the_sidecar", '[server] stop did not finish before the quit ceiling; force-reaping the sidecar');
    await Promise.race([
      forceReapServer(),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);
    await waitForReapedStartToSettle();
  }

  // The refresh token rotates on refresh; a write still queued when the
  // process exits would leave the previous one on disk.
  if (!(await runQuitFlushes())) {
    diagnostic("main.app", "WARNING", "token_store_flush_did_not_finish_before_quit", '[token-store] pending token writes did not finish before the quit ceiling');
  }
  // A clean quit: the next run does not read this one as an unexpected close.
  clearCloseMarker();
}

app.on('window-all-closed', async () => {
  // On macOS the app stays in the Dock with its sidecar running; quitting
  // goes through before-quit, which drains it.
  if (!shouldQuitWhenAllWindowsClosed(process.platform)) return;
  await requestQuitDrain();
  app.quit();
});

// Block the quit until the python child has actually exited. Earlier
// this was `void stopServer()` — fire-and-forget — which meant
// Electron exited (often within milliseconds of SIGTERM) before the
// python had time to respond. The child got reparented to launchd
// (PPID=1) and kept running, holding port 26866. The next launch's
// new python couldn't bind, fell back to talking to the orphan, and
// since the orphan's cwd was inside a now-deleted bundle directory,
// every chat completion crashed in `os.getcwd()` with [Errno 2].
//
// `event.preventDefault()` defers the quit; we re-call `app.quit()`
// after the drain finishes. Guarded by `quitReady` so the second
// invocation skips the deferral and the app exits cleanly.
//
// While hosted agents run, the quit first asks the window (quit-confirm.ts).
// Its hook returns before `appQuitting` is set or the drain starts, so a
// Cancel leaves the app running as it was.
const quitConfirm = createQuitConfirm({
  ipc: ipcMain,
  window: () => mainWindow,
  quitting: () => appQuitting || quitDrain !== null,
  signalled: quitSignalled,
  installing: () => getShellAutoUpdateSnapshot().phase === 'installing',
  agentsRunning: factoryAgentsRunning,
  askAgents: factoryQuitAskAgents,
  show: focusMainWindow,
  quit: () => app.quit(),
});
app.on('before-quit', (event) => {
  if (quitConfirm.intercept(event)) return;
  appQuitting = true;
  if (quitReady) return;
  event.preventDefault();
  if (quitDrain) return;
  requestQuitDrain().finally(() => {
    app.quit();
  });
});

// Termination signals (Ctrl-C under `npm run dev`) go through the same drain,
// once. The helper waits for the app to be ready; see quit-signals.ts for why.
void installQuitSignalHandlers(app);
