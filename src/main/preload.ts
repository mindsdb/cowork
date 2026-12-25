import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { InstallStep } from './installer';
import { IPC } from '../shared/ipc-channels';
import type { UpdateAction } from '../shared/update-coordinator';
import type { ServerStartOptions, ServerState } from '../shared/server-status';
import type { CodeFolderPickOptions } from '../shared/code-folder-pick';
import type { TaskWork } from './coding-workspace';
import type { DockOp } from '../shared/widget-dock';
import type { CallAction, CallState, MainCallAction, ComputerControlBridge, ComputerStatus, PillRect, TalkEdge, WidgetEvent } from '../shared/computer-contract';
import { electronHostsInAppBrowser, type BrowserLoginAnswer, type BrowserViewState, type InAppBrowserBridge, type StageBounds } from '../shared/browser-contract';
import { factoryWorkspaceBridge, factoryNotificationBridge, factoryHealthBridge, factoryLaunchBridge, factoryRecordsBridge, factoryStartBridge, factoryTrayBridge, factorySendQueueBridge, factoryChatDraftsBridge } from './factory/preload-bridge';
import { userTerminalBridge } from './factory/user-terminal-bridge';

/* The in-app browser's pane (browser-host.ts). The renderer reaches it only
   through platform/host.ts, and main answers it only from this window's main
   frame. */
const inAppBrowser: InAppBrowserBridge = {
  ready: () => ipcRenderer.invoke(IPC.BROWSER_READY),
  show: (sessionId: string, bounds: StageBounds) => ipcRenderer.invoke(IPC.BROWSER_SHOW, sessionId, bounds),
  hide: () => ipcRenderer.invoke(IPC.BROWSER_HIDE),
  setBounds: (bounds: StageBounds) => ipcRenderer.invoke(IPC.BROWSER_SET_BOUNDS, bounds),
  open: (sessionId: string, url: string | null) => ipcRenderer.invoke(IPC.BROWSER_OPEN, sessionId, url),
  back: (sessionId: string) => ipcRenderer.invoke(IPC.BROWSER_NAVIGATE, sessionId, 'back'),
  forward: (sessionId: string) => ipcRenderer.invoke(IPC.BROWSER_NAVIGATE, sessionId, 'forward'),
  reload: (sessionId: string) => ipcRenderer.invoke(IPC.BROWSER_NAVIGATE, sessionId, 'reload'),
  activateTab: (sessionId: string, tabId: string) => ipcRenderer.invoke(IPC.BROWSER_ACTIVATE_TAB, sessionId, tabId),
  takeOver: (sessionId: string) => ipcRenderer.invoke(IPC.BROWSER_TAKE_OVER, sessionId),
  handBack: (sessionId: string) => ipcRenderer.invoke(IPC.BROWSER_HAND_BACK, sessionId),
  answerLogin: (sessionId: string, answer: BrowserLoginAnswer | null) => ipcRenderer.invoke(IPC.BROWSER_ANSWER_LOGIN, sessionId, answer),
  answerDownload: (sessionId: string, downloadId: string, save: boolean) => ipcRenderer.invoke(IPC.BROWSER_ANSWER_DOWNLOAD, sessionId, downloadId, save),
  clearData: () => ipcRenderer.invoke(IPC.BROWSER_CLEAR_DATA),
  onState: (cb: (state: BrowserViewState) => void) => {
    const listener = (_: unknown, state: BrowserViewState) => cb(state);
    ipcRenderer.on(IPC.BROWSER_STATE, listener);
    return () => ipcRenderer.removeListener(IPC.BROWSER_STATE, listener);
  },
};

/** What the preload exposes of the in-app browser: the flag and the pane. */
export interface InAppBrowserExposure {
  supportsInAppBrowser: boolean;
  browser: InAppBrowserBridge | undefined;
}

/** The in-app browser's part of the preload's API. On a supported Electron
    the flag is true and the pane is there; below the floor the flag is
    false and there is no pane. */
export function inAppBrowserExposure(electronVersion: string | undefined, browser: InAppBrowserBridge): InAppBrowserExposure {
  const supported = electronHostsInAppBrowser(electronVersion);
  return { supportsInAppBrowser: supported, browser: supported ? browser : undefined };
}

/* "Talk to your Mac" and "Talk to your PC" (computer-host.ts). Main passes
   --cowork-computer-control=1 only where the helper binary ships, and
   --cowork-computer-os=<darwin|win32> on an OS with a helper. Settings uses the first group;
   the floating widget the second. Main answers Settings only from the main
   window's main frame, and the widget only from its own. */
const supportsComputerControl = process.argv.includes('--cowork-computer-control=1');
// An unpackaged run on macOS whose helper isn't built: Settings says how to build it.
const computerHelperMissing = process.argv.includes('--cowork-computer-helper-missing=1');
const computerOsArgument = process.argv.find((a) => a.startsWith('--cowork-computer-os='))?.slice('--cowork-computer-os='.length);
const computerOs = computerOsArgument === 'darwin' || computerOsArgument === 'win32' ? computerOsArgument : undefined;

function listen<T>(channel: string) {
  return (cb: (payload: T) => void) => {
    const listener = (_: IpcRendererEvent, payload: T) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => { ipcRenderer.removeListener(channel, listener); };
  };
}

const computerControl: ComputerControlBridge = {
  getStatus: (): Promise<ComputerStatus> => ipcRenderer.invoke(IPC.COMPUTER_STATUS_GET),
  refresh: (): Promise<ComputerStatus> => ipcRenderer.invoke(IPC.COMPUTER_REFRESH),
  setShortcut: (shortcut: string): Promise<ComputerStatus> => ipcRenderer.invoke(IPC.COMPUTER_SET_SHORTCUT, shortcut),
  openPrivacy: (pane: string) => ipcRenderer.invoke(IPC.COMPUTER_OPEN_PRIVACY, pane),
  requestPermission: (kind: string): Promise<ComputerStatus> => ipcRenderer.invoke(IPC.COMPUTER_REQUEST_PERMISSION, kind),
  onStatus: listen<ComputerStatus>(IPC.COMPUTER_STATUS),
  onOpenSettings: (cb: () => void) => listen<void>(IPC.COMPUTER_OPEN_SETTINGS)(() => cb()),
  onWidgetEvent: listen<WidgetEvent>(IPC.COMPUTER_WIDGET_STATE),
  onTalk: listen<TalkEdge>(IPC.COMPUTER_TALK),
  answerConfirm: (answer: { id: string; choice?: 'approve' | 'cancel'; hover?: boolean }) => ipcRenderer.send(IPC.COMPUTER_CONFIRM_ANSWER, answer),
  setPill: (rect: PillRect | null, focus: boolean) => ipcRenderer.send(IPC.COMPUTER_PILL_RECT, { rect, focus }),
  submitText: (text: string) => ipcRenderer.invoke(IPC.COMPUTER_SUBMIT_TEXT, text),
  turnEnded: () => ipcRenderer.send(IPC.COMPUTER_TURN_ENDED),
  turnActivity: () => ipcRenderer.send(IPC.COMPUTER_TURN_ACTIVITY),
  setTrayLabels: (labels: Record<string, string>) => ipcRenderer.send(IPC.COMPUTER_TRAY_LABELS, labels),
  orbMenu: (x: number, y: number) => ipcRenderer.send(IPC.COMPUTER_ORB_MENU, { x, y }),
  dock: (id: number, op: DockOp) => ipcRenderer.invoke(IPC.COMPUTER_WIDGET_DOCK, { id, op }),
  cancelTurn: () => ipcRenderer.send(IPC.COMPUTER_TURN_CANCEL),
  callControl: (action: CallAction) => ipcRenderer.send(IPC.COMPUTER_CALL_REQUEST, action),
  setVoiceAvailable: (available: boolean) => ipcRenderer.send(IPC.COMPUTER_VOICE_AVAILABLE, available === true),
  // `at`: when main handed it on (epoch ms), for timing the call's start.
  onCallControl: (cb: (action: MainCallAction, at?: number) => void) => {
    const listener = (_: IpcRendererEvent, action: MainCallAction, at?: number) => cb(action, typeof at === 'number' ? at : undefined);
    ipcRenderer.on(IPC.COMPUTER_CALL_CONTROL, listener);
    return () => { ipcRenderer.removeListener(IPC.COMPUTER_CALL_CONTROL, listener); };
  },
  reportCallState: (state: CallState) => ipcRenderer.send(IPC.COMPUTER_CALL_STATE, state),
  onAntonRequest: (cb: (request: Record<string, unknown>, answer: (reply: unknown) => void) => void) => {
    const listener = (_: IpcRendererEvent, key: string, request: Record<string, unknown>) => {
      cb(request && typeof request === 'object' ? request : {}, (reply) => ipcRenderer.send(IPC.COMPUTER_ANTON_REPLY, key, reply));
    };
    ipcRenderer.on(IPC.COMPUTER_ANTON_REQUEST, listener);
    return () => { ipcRenderer.removeListener(IPC.COMPUTER_ANTON_REQUEST, listener); };
  },
};

// ENG-439: main resolves a per-OS-user server port and passes it to the
// renderer process via additionalArguments. Parse it once here so the host
// abstraction can address our own sidecar instead of a hardcoded 26866.
function parseServerPort(): number | null {
  const arg = process.argv.find((a) => a.startsWith('--cowork-server-port='));
  if (!arg) return null;
  const port = Number(arg.split('=')[1]);
  return Number.isInteger(port) && port > 0 ? port : null;
}

contextBridge.exposeInMainWorld('antontron', {
  // Resolved loopback server port (ENG-439); null if main didn't pass one.
  serverPort: parseServerPort(),
  // Optional reachable control-plane origin for connecting another physical
  // computer. The renderer validates this before placing it in setup commands.
  codeControlPlaneOrigin: process.env.COWORK_CODE_CONTROL_PLANE_URL?.trim() || null,
  // Deployment capability, deliberately separate from the user's local
  // opt-in. Desktop builds expose Code unless an emergency rollout kill
  // switch explicitly disables it; hosted web receives no Electron bridge
  // and therefore cannot expose the feature.
  codeModeAvailable: process.env.COWORK_CODE_MODE_AVAILABLE !== 'false',
  // The user's home folder, which a Factory agent's line shows as "~".
  homeDir: process.env.HOME || process.env.USERPROFILE || null,
  // Step-by-step voice (ENG-5770): off unless COWORK_VOICE_STEP_MODE is 1 or true.
  voiceStepMode: /^(?:1|true)$/i.test(process.env.COWORK_VOICE_STEP_MODE ?? ''),
  // The voice step loop (ENG-5836 step-loop.1): off unless COWORK_VOICE_LOOP is 1 or true.
  voiceLoop: /^(?:1|true)$/i.test(process.env.COWORK_VOICE_LOOP ?? ''),
  // The loop over computer-map.1 and computer-api.1 (ENG-5836, the rebuild): off unless COWORK_VOICE_COMPUTER_API is 1
  // or true (with COWORK_VOICE_LOOP).
  voiceComputerApi: /^(?:1|true)$/i.test(process.env.COWORK_VOICE_COMPUTER_API ?? ''),
  // On that loop, which decider the server runs: 'simple' when COWORK_VOICE_DECIDER is simple, else today's ('').
  voiceDecider: /^simple$/i.test(process.env.COWORK_VOICE_DECIDER ?? '') ? 'simple' : '',
  // This shell's main process guards the document preview frame
  // (document-preview-guard.ts). The renderer previews .xlsx, .docx, .pptx
  // and .pdf files only when this is true, so an older shell keeps opening
  // them in the default app.
  supportsDocumentPreview: true,
  // The name an artifact frame mounts with: the frame then reaches only its
  // own artifact's server routes (server-frame-access.ts). The renderer
  // registers frames only where this is a function.
  registerArtifactFrame: (url: string): Promise<string | null> => ipcRenderer.invoke(IPC.ARTIFACT_FRAME_REGISTER, url),
  // This shell keeps preview listener requests off proxies and out of the OS browser.
  supportsPreviewListener: true,
  // This shell's main process hosts the in-app browser (browser-host.ts), on
  // Electron 44 or later only. The renderer shows the desktop browser pane
  // only when this is true, so a UI that updates ahead of an older shell, or
  // a shell on an unsupported Electron, shows no pane and never registers a
  // browser.
  ...inAppBrowserExposure(process.versions.electron, inAppBrowser),
  // "Talk to your Mac" / "Talk to your PC": true where this shell ships the helper.
  supportsComputerControl,
  computerHelperMissing,
  // The helper's OS, on a shell that names it (ENG-5822); older Mac shells don't.
  computerOs,
  computer: supportsComputerControl ? computerControl : undefined,
  /* Main says the local server took the in-app browser's registration
     (browser-host.ts), so the UI asks GET /browse/status again. */
  onBrowserRegistered: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.BROWSER_REGISTERED, listener);
    return () => ipcRenderer.removeListener(IPC.BROWSER_REGISTERED, listener);
  },
  // Installer
  checkInstall: () => ipcRenderer.invoke(IPC.INSTALL_CHECK),
  startInstall: () => ipcRenderer.invoke(IPC.INSTALL_START),
  cancelInstall: () => ipcRenderer.invoke(IPC.INSTALL_CANCEL),

  // Anton python server lifecycle
  serverInfo:   () => ipcRenderer.invoke('server:get-info'),
  serverStart:  (opts?: ServerStartOptions) => ipcRenderer.invoke('server:start', opts),
  serverStop:   () => ipcRenderer.invoke('server:stop'),
  // Diagnostics — last start error + tail of stdout/stderr. Used
  // by the renderer's "why is the backend offline?" help modal.
  serverDiagnostics: () => ipcRenderer.invoke('server:get-diagnostics'),
  // Main sends the sidecar's state on every change, a crash and a restart included.
  onServerState: (cb: (state: ServerState) => void) => {
    const listener = (_: unknown, state: ServerState) => cb(state);
    ipcRenderer.on(IPC.SERVER_STATE, listener);
    return () => ipcRenderer.removeListener(IPC.SERVER_STATE, listener);
  },
  /* What a person can do after the server would not open its local data
     store. Main decides from its own record of the last start whether each
     may run, so none takes an argument. The renderer shows the buttons only
     on a shell that has all three. */
  dataStoreStartFresh: () => ipcRenderer.invoke(IPC.SERVER_DATA_STORE_START_FRESH),
  dataStoreUpgrade: () => ipcRenderer.invoke(IPC.SERVER_DATA_STORE_UPGRADE),
  quitApp: () => ipcRenderer.invoke(IPC.APP_QUIT),
  // PKCE OAuth — accepts either the builtin shape { engine, name } (main
  // handles credentials + full flow) or the BYOK shape { authUrl, ... }
  // (returns tokens to renderer). Returns the resulting tokens or an error.
  oauthConnect: (opts: { engine: string; name?: string } | {
    authUrl: string; tokenUrl: string; clientId: string;
    clientSecret?: string; scopes: string[]; extraAuthParams?: Record<string, string>;
    redirectPort?: number;
  }) => ipcRenderer.invoke(IPC.OAUTH_CONNECT, opts),
  oauthCancel: () => ipcRenderer.invoke(IPC.OAUTH_CANCEL),
  // Disconnect a builtin OAuth connection: stops the refresh loop,
  // removes the keychain entry, and deletes the vault record.
  keychainRevoke: (opts: { engine: string; name: string; accountEmail: string }) =>
    ipcRenderer.invoke(IPC.KEYCHAIN_REVOKE, opts),
  setConnectionAccessMode: (opts: { engine: string; name: string; accessMode: string }) =>
    ipcRenderer.invoke(IPC.CONNECTIONS_SET_ACCESS_MODE, opts),
  customMcpConnect: (opts: { label: string; url: string; clientId?: string; clientSecret?: string; confirmedLoginHosts?: string[] }) =>
    ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_CONNECT, opts),
  customMcpTools: (opts: { id: string }) => ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_TOOLS, opts),
  customMcpSetTools: (opts: { id: string; tools: string[] }) => ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_SET_TOOLS, opts),
  customMcpReconnect: (opts: { id: string; confirmedLoginHosts?: string[] }) =>
    ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_RECONNECT, opts),
  customMcpDisconnect: (opts: { id: string }) => ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_DISCONNECT, opts),
  customMcpAvailable: () => ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_AVAILABLE),
  customMcpSummary: (opts: { id: string }) => ipcRenderer.invoke(IPC.CONNECTIONS_CUSTOM_MCP_SUMMARY, opts),
  notionSearchPages: (opts: { name: string; query: string }) =>
    ipcRenderer.invoke(IPC.NOTION_SEARCH_PAGES, opts),
  notionFetchPage: (opts: { name: string; page: string }) =>
    ipcRenderer.invoke(IPC.NOTION_FETCH_PAGE, opts),
  connectionToolContext: (opts: { disabledConnections: { engine: string; name: string; datasource_id?: number }[] }) =>
    ipcRenderer.invoke(IPC.CONNECTIONS_TOOL_CONTEXT, opts),
  publishWithApproval: (opts: {
    kind: 'publish' | 'update';
    path: string;
    access?: Record<string, unknown>;
    approvedDatasources: { engine: string; name: string }[];
  }) => ipcRenderer.invoke(IPC.PUBLISH_WITH_APPROVAL, opts),
  // Fires when the background token-refresh loop encounters a failure.
  // Returns an unsubscribe function.
  onOAuthRefreshError: (cb: (payload: { engine: string; name: string; accountEmail: string; permanent: boolean }) => void) => {
    const listener = (_: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on(IPC.OAUTH_REFRESH_ERROR, listener);
    return () => ipcRenderer.removeListener(IPC.OAUTH_REFRESH_ERROR, listener);
  },
  // Opens the Google Picker in the OS browser for a builtin OAuth
  // connection and resolves with the files the user selected there.
  oauthPickDriveFiles: (opts: { engine: string; name: string; accountEmail: string; fileIds?: string[]; projectName?: string }) =>
    ipcRenderer.invoke(IPC.OAUTH_PICK_DRIVE_FILES, opts),
  oauthCancelPicker: () => ipcRenderer.invoke(IPC.OAUTH_CANCEL_PICKER),

  // MindsHub onboarding — see main/app.ts for the rationale on
  // why these are split out from the generic oauth:connect bridge.
  mindshubLogin: () => ipcRenderer.invoke(IPC.MINDSHUB_LOGIN),
  mindshubSignup: () => ipcRenderer.invoke(IPC.MINDSHUB_SIGNUP),
  mindshubRefresh: () => ipcRenderer.invoke(IPC.MINDSHUB_REFRESH),
  mindshubFinalize: (organizationId?: string, chosenByUser?: boolean) =>
    ipcRenderer.invoke(IPC.MINDSHUB_FINALIZE, organizationId, chosenByUser),
  // Deliberately a separate method rather than the second argument above.
  // Renderer bundles update over the air while `src/main/**` only arrives when
  // the shell relaunches into a new build, so a new renderer routinely runs
  // against an older shell (docs/update-behavior.md, "Supported desktop
  // window") — and an older shell's `mindshubFinalize` silently drops a second
  // argument.
  // A method the old preload does not have is something the renderer can
  // actually test for, which the established `typeof bridge.x === 'function'`
  // checks in host.ts already rely on (ENG-2199).
  mindshubFinalizeChosen: (organizationId: string) =>
    ipcRenderer.invoke(IPC.MINDSHUB_FINALIZE, organizationId, true),
  mindshubGetCachedToken: () => ipcRenderer.invoke(IPC.MINDSHUB_GET_CACHED_TOKEN),
  mindshubSetUserKey: (key: string) => ipcRenderer.invoke(IPC.MINDSHUB_SET_USER_KEY, key),
  mindshubListOrgs: () => ipcRenderer.invoke(IPC.MINDSHUB_LIST_ORGS),
  mindshubSwitchOrg: (organizationId: string) => ipcRenderer.invoke(IPC.MINDSHUB_SWITCH_ORG, organizationId),
  mindshubArtifactSharePermission: () => ipcRenderer.invoke(IPC.MINDSHUB_ARTIFACT_SHARE_PERMISSION),
  mindshubBrandImages: (urls: unknown) => ipcRenderer.invoke(IPC.MINDSHUB_BRAND_IMAGES, urls),
  mindshubOrgIconUris: (urls: unknown) => ipcRenderer.invoke(IPC.MINDSHUB_ORG_ICON_URIS, urls),
  // Fires whenever the MindsHub session state changes in the main
  // process (login, silent refresh, logout, session death). Returns an
  // unsubscribe function.
  onMindsHubAuthChanged: (cb: (payload: { authenticated: boolean }) => void) => {
    const listener = (_: IpcRendererEvent, payload: { authenticated: boolean }) => cb(payload);
    ipcRenderer.on(IPC.MINDSHUB_AUTH_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.MINDSHUB_AUTH_CHANGED, listener);
  },
  onMindsHubCredentialChanged: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.MINDSHUB_CREDENTIAL_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.MINDSHUB_CREDENTIAL_CHANGED, listener);
  },
  // Whether main names a Factory account for the current store, which can
  // differ from the MindsHub flag above: read on mount, then pushed after
  // every auth transition and sidecar state change. Returns an unsubscribe.
  getFactoryAccountState: () => ipcRenderer.invoke(IPC.FACTORY_ACCOUNT_STATE_GET),
  onFactoryAccountChanged: (cb: (state: unknown) => void) => {
    const listener = (_: IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on(IPC.FACTORY_ACCOUNT_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.FACTORY_ACCOUNT_CHANGED, listener);
  },

  // Open a local file/folder in the OS default handler.
  openPath:     (p: string) => ipcRenderer.invoke('shell:open-path', p),
  supportsLibraryAttachmentActions: process.platform === 'darwin',
  actOnLibraryAttachment: (id: string, action: string) => ipcRenderer.invoke(IPC.FACTORY_LIBRARY_FILE_ACTION, id, action),
  flushLibraryDrafts: () => ipcRenderer.invoke(IPC.FACTORY_LIBRARY_DRAFTS_FLUSH),
  showItemInFolder: (p: string) => ipcRenderer.invoke(IPC.SHOW_ITEM_IN_FOLDER, p),
  pickCodeFolder: (options?: CodeFolderPickOptions) => ipcRenderer.invoke(IPC.CODE_PICK_FOLDER, options),
  // The voice call's actions on this computer (ENG-5766): resolves one sentence.
  computerAction: (action: string, args: unknown) => ipcRenderer.invoke(IPC.COMPUTER_ACTION, action, args),
  // operate_computer's loop (ENG-5770): op is observe | act_body | confirm | dismiss_confirm | record.
  computerNav: (op: string, args: unknown) => ipcRenderer.invoke(IPC.COMPUTER_NAV, op, args),
  // A floating widget's page about its own window (ENG-5836): fit | close | ask | open.
  widgetWindow: (op: string, args: unknown) => ipcRenderer.invoke(IPC.VOICE_WIDGET_WINDOW, op, args),
  onWidgetAsk: (cb: (ask: unknown) => void) => {
    const listener = (_: IpcRendererEvent, ask: unknown) => cb(ask);
    ipcRenderer.on(IPC.VOICE_WIDGET_ASK, listener);
    return () => ipcRenderer.removeListener(IPC.VOICE_WIDGET_ASK, listener);
  },
  // A widget's page: a change said by voice, to type into its ask row and send (W3).
  onWidgetFill: (cb: (fill: unknown) => void) => {
    const listener = (_: IpcRendererEvent, fill: unknown) => cb(fill);
    ipcRenderer.on(IPC.VOICE_WIDGET_FILL, listener);
    return () => ipcRenderer.removeListener(IPC.VOICE_WIDGET_FILL, listener);
  },
  // A widget's page: "minimize the widget" by voice; it folds itself as its − does.
  onWidgetFold: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.VOICE_WIDGET_FOLD, listener);
    return () => ipcRenderer.removeListener(IPC.VOICE_WIDGET_FOLD, listener);
  },
  // A generating widget's page: the task's progress lines and its end (W4).
  onWidgetProgress: (cb: (update: unknown) => void) => {
    const listener = (_: IpcRendererEvent, update: unknown) => cb(update);
    ipcRenderer.on(IPC.VOICE_WIDGET_PROGRESS, listener);
    return () => ipcRenderer.removeListener(IPC.VOICE_WIDGET_PROGRESS, listener);
  },

  // Coding mode: detect a local `claude` CLI, relaunch a saved task in an embedded PTY.
  detectClaudeCode: () => ipcRenderer.invoke(IPC.CODING_DETECT_CLI),
  getCodingTerminalMode: (taskId: string) => ipcRenderer.invoke(IPC.CODING_TERMINAL_MODE, taskId),
  startCodingTerminal: (
    taskId: string,
    opts: { projectPath: string; mode?: 'mindshub' | 'own_login'; model?: string },
    cols: number,
    rows: number,
  ) => ipcRenderer.invoke(IPC.CODING_TERMINAL_START, taskId, opts, cols, rows),
  sendCodingTerminalInput: (taskId: string, data: string) =>
    ipcRenderer.invoke(IPC.CODING_TERMINAL_INPUT, taskId, data),
  resizeCodingTerminal: (taskId: string, cols: number, rows: number) =>
    ipcRenderer.invoke(IPC.CODING_TERMINAL_RESIZE, taskId, cols, rows),
  isCodingTerminalRunning: (taskId: string) =>
    ipcRenderer.invoke(IPC.CODING_TERMINAL_IS_RUNNING, taskId),
  killCodingTerminal: (taskId: string) =>
    ipcRenderer.invoke(IPC.CODING_TERMINAL_KILL, taskId),
  // alsoDeleting: the ids of the other tasks in the same delete.
  inspectCodingTask: (taskId: string, projectPath: string, alsoDeleting: readonly string[] = []) =>
    ipcRenderer.invoke(IPC.CODING_INSPECT_TASK, taskId, projectPath, alsoDeleting),
  removeCodingTask: (taskId: string, projectPath: string, confirmed: TaskWork | null, alsoDeleting: readonly string[] = []) =>
    ipcRenderer.invoke(IPC.CODING_REMOVE_TASK, taskId, projectPath, confirmed, alsoDeleting),
  onCodingTerminalData: (cb: (taskId: string, data: string) => void) => {
    const listener = (_: IpcRendererEvent, taskId: string, data: string) => cb(taskId, data);
    ipcRenderer.on(IPC.CODING_TERMINAL_DATA, listener);
    return () => ipcRenderer.removeListener(IPC.CODING_TERMINAL_DATA, listener);
  },
  onCodingTerminalExit: (cb: (taskId: string, exitCode: number) => void) => {
    const listener = (_: IpcRendererEvent, taskId: string, exitCode: number) => cb(taskId, exitCode);
    ipcRenderer.on(IPC.CODING_TERMINAL_EXIT, listener);
    return () => ipcRenderer.removeListener(IPC.CODING_TERMINAL_EXIT, listener);
  },
  onWindowVisibility: (cb: (visible: boolean) => void) => {
    const listener = (_: IpcRendererEvent, visible: boolean) => cb(visible);
    ipcRenderer.on(IPC.APP_WINDOW_VISIBILITY, listener);
    return () => ipcRenderer.removeListener(IPC.APP_WINDOW_VISIBILITY, listener);
  },
  onInstallLog: (cb: (msg: string) => void) => {
    const listener = (_: IpcRendererEvent, msg: string) => cb(msg);
    ipcRenderer.on(IPC.INSTALL_LOG, listener);
    return () => ipcRenderer.removeListener(IPC.INSTALL_LOG, listener);
  },
  onInstallProgress: (cb: (steps: InstallStep[]) => void) => {
    const listener = (_: IpcRendererEvent, steps: InstallStep[]) => cb(steps);
    ipcRenderer.on(IPC.INSTALL_PROGRESS, listener);
    return () => ipcRenderer.removeListener(IPC.INSTALL_PROGRESS, listener);
  },
  onInstallDone: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.INSTALL_DONE, listener);
    return () => ipcRenderer.removeListener(IPC.INSTALL_DONE, listener);
  },
  onInstallError: (cb: (err: string) => void) => {
    const listener = (_: IpcRendererEvent, err: string) => cb(err);
    ipcRenderer.on(IPC.INSTALL_ERROR, listener);
    return () => ipcRenderer.removeListener(IPC.INSTALL_ERROR, listener);
  },
  onInstallCancelled: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(IPC.INSTALL_CANCELLED, listener);
    return () => ipcRenderer.removeListener(IPC.INSTALL_CANCELLED, listener);
  },

  // Auth (Electron-only)
  getAccessToken: () => ipcRenderer.invoke(IPC.AUTH_GET_ACCESS_TOKEN),
  logout: () => ipcRenderer.invoke(IPC.AUTH_LOGOUT),
  accountOwnershipPending: () => ipcRenderer.invoke(IPC.ACCOUNT_OWNERSHIP_PENDING),
  // Resolved at preload time, which re-runs on every reload, so it is never the
  // stale value an additionalArguments entry would be after a sign-out reload.
  accountSession: (() => {
    try {
      return ipcRenderer.sendSync(IPC.ACCOUNT_SIGNED_IN_SYNC) as {
        accountId: string | null;
        legacyState: 'keep' | 'purge' | 'undecided';
        organizationId: string | null;
      };
    } catch { return { accountId: null, legacyState: 'keep' as const, organizationId: null }; }
  })(),
  decideAccountOwnership: (accountId: string, keepExisting: boolean) =>
    ipcRenderer.invoke(IPC.ACCOUNT_OWNERSHIP_DECIDE, { accountId, keepExisting }),

  // The agent's usage events, the shared browser's included.
  getUsageEventsPref: () => ipcRenderer.invoke(IPC.USAGE_EVENTS_GET),
  setUsageEventsPref: (enabled: boolean) => ipcRenderer.invoke(IPC.USAGE_EVENTS_SET, enabled),

  // Settings / Onboarding
  readSettings: () => ipcRenderer.invoke(IPC.SETTINGS_READ),
  saveSettings: (content: string) => ipcRenderer.invoke(IPC.SETTINGS_SAVE, content),
  checkConfigured: () => ipcRenderer.invoke(IPC.SETTINGS_CHECK_CONFIGURED),
  validateProvider: (provider: string, apiKey: string, baseUrl?: string, model?: string) =>
    ipcRenderer.invoke(IPC.SETTINGS_VALIDATE, provider, apiKey, baseUrl, model),

  // Server
  restartServer: () => ipcRenderer.invoke(IPC.SERVER_RESTART),
  factoryStart: factoryStartBridge(ipcRenderer),
  factoryHealth: factoryHealthBridge(ipcRenderer),
  factoryRecords: factoryRecordsBridge(ipcRenderer),
  factoryWorkspace: factoryWorkspaceBridge(ipcRenderer),
  factoryNotifications: factoryNotificationBridge(ipcRenderer),
  factoryLaunch: factoryLaunchBridge(ipcRenderer),
  factoryTray: factoryTrayBridge(ipcRenderer),
  factorySendQueue: factorySendQueueBridge(ipcRenderer),
  factoryChatDrafts: factoryChatDraftsBridge(ipcRenderer),
  userTerminal: userTerminalBridge(ipcRenderer),

  // UI Updates
  checkForUpdate: () => ipcRenderer.invoke(IPC.UI_UPDATE_CHECK),
  // `options.force` skips the running-task confirmation (ENG-3291); the renderer
  // sets it only after the user has confirmed.
  applyUpdate: (options?: { force?: boolean }) => ipcRenderer.invoke(IPC.UI_UPDATE_APPLY, options),
  getShellUpdate: () => ipcRenderer.invoke(IPC.UI_SHELL_UPDATE_GET),
  getShellAutoUpdate: () => ipcRenderer.invoke(IPC.SHELL_UPDATE_GET),
  checkShellAutoUpdate: () => ipcRenderer.invoke(IPC.SHELL_UPDATE_CHECK),
  downloadShellAutoUpdate: () => ipcRenderer.invoke(IPC.SHELL_UPDATE_DOWNLOAD),
  installShellAutoUpdate: (options?: { force?: boolean }) => ipcRenderer.invoke(IPC.SHELL_UPDATE_INSTALL, options),
  onShellAutoUpdate: (cb: (snapshot: Record<string, unknown>) => void) => {
    const listener = (_: IpcRendererEvent, snapshot: Record<string, unknown>) => cb(snapshot);
    ipcRenderer.on(IPC.SHELL_UPDATE_STATUS, listener);
    return () => ipcRenderer.removeListener(IPC.SHELL_UPDATE_STATUS, listener);
  },
  onUpdateStatus: (cb: (status: { phase: string; version?: string }) => void) => {
    const listener = (_: IpcRendererEvent, status: { phase: string; version?: string }) => cb(status);
    ipcRenderer.on(IPC.UI_UPDATE_STATUS, listener);
    return () => ipcRenderer.removeListener(IPC.UI_UPDATE_STATUS, listener);
  },
  // UI/server update outcomes main journaled while the window was reloading.
  // The renderer reports them to PostHog on boot and acks what landed.
  drainUpdateJournal: () => ipcRenderer.invoke(IPC.UPDATE_JOURNAL_DRAIN),
  ackUpdateJournal: (ids: string[]) => ipcRenderer.invoke(IPC.UPDATE_JOURNAL_ACK, ids),
  setScheduleKeepAwake: (active: boolean) => ipcRenderer.invoke(IPC.SCHEDULE_KEEP_AWAKE, active),
  getUpdateState: () => ipcRenderer.invoke(IPC.UPDATE_STATE_GET),
  onUpdateState: (cb: (state: Record<string, unknown>) => void) => {
    const listener = (_: IpcRendererEvent, state: Record<string, unknown>) => cb(state);
    ipcRenderer.on(IPC.UPDATE_STATE, listener);
    return () => ipcRenderer.removeListener(IPC.UPDATE_STATE, listener);
  },
  applyUpdates: (options?: { force?: boolean; action?: UpdateAction }) => ipcRenderer.invoke(IPC.UPDATE_APPLY, options),

  // Resolves once the boot sequence settles; the renderer awaits this before
  // leaving the loading screen so a boot update can't flash the UI (ENG-749).
  awaitBootReady: () => ipcRenderer.invoke(IPC.BOOT_AWAIT_READY),
  skipLaunchUpdate: () => ipcRenderer.invoke(IPC.BOOT_SKIP_UPDATE),

  // App
  getPlatform: () => process.platform,
  getUIVersion: () => ipcRenderer.invoke(IPC.APP_UI_VERSION),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.OPEN_EXTERNAL, url),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
});
