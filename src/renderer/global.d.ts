/// <reference types="vite/client" />

interface AntonTronAPI {
  serverPort?: number | null;
  codeControlPlaneOrigin?: string | null;
  codeModeAvailable?: boolean;
  /** The user's home folder, or null on a shell that doesn't pass it. */
  homeDir?: string | null;
  getCodingTerminalMode?: (taskId: string) => Promise<import('./platform/host').CodingTerminalMode | null>;
  voiceStepMode?: boolean;
  /** The voice step loop (COWORK_VOICE_LOOP). */
  voiceLoop?: boolean;
  /** The step loop over computer-map.1 and computer-api.1 (COWORK_VOICE_COMPUTER_API). */
  voiceComputerApi?: boolean;
  /** On that loop, the server's decider: 'simple' (COWORK_VOICE_DECIDER=simple), else today's. */
  voiceDecider?: string;
  /** True on shells whose main process guards the document preview frame. */
  supportsDocumentPreview?: boolean;
  /** The name to mount an artifact frame with, on shells that scope artifact frames to their own routes. */
  registerArtifactFrame?: (url: string) => Promise<string | null>;
  /** True on shells that keep preview listener requests off proxies and out of the OS browser. */
  supportsPreviewListener?: boolean;
  /** True on shells whose main process hosts the in-app browser. */
  supportsInAppBrowser?: boolean;
  browser?: import('../shared/browser-contract').InAppBrowserBridge;
  /** True on shells that ship the computer-control helper ("Talk to your Mac", "Talk to your PC"). */
  supportsComputerControl?: boolean;
  computerHelperMissing?: boolean;
  /** The helper's OS, on shells from ENG-5822 on: what the renderer's words and capability checks read. */
  computerOs?: 'darwin' | 'win32';
  computer?: import('../shared/computer-contract').ComputerControlBridge;
  /** Main says the local server took the in-app browser's registration. */
  onBrowserRegistered?: (cb: () => void) => () => void;
  checkInstall: () => Promise<{ antonInstalled: boolean; serverDepsReady: boolean }>;
  startInstall: () => Promise<boolean>;
  cancelInstall: () => Promise<boolean>;
  onInstallLog: (cb: (msg: string) => void) => () => void;
  onInstallProgress: (cb: (steps: import('./platform/host').InstallStep[]) => void) => () => void;
  onInstallDone: (cb: () => void) => () => void;
  onInstallError: (cb: (err: string) => void) => () => void;
  onInstallCancelled: (cb: () => void) => () => void;

  readSettings: () => Promise<Record<string, string>>;
  saveSettings: (content: string) => Promise<boolean>;
  restartServer: () => Promise<void>;
  /** The start guard's failure state and actions; absent on older shells. */
  factoryStart?: import('../shared/factory-start').FactoryStartBridge;
  /** Desktop Factory layout storage and native tab-close events. */
  factoryWorkspace?: import('../shared/factory-workspace').FactoryWorkspaceBridge;
  factoryNotifications?: import('../shared/factory-notification-bridge').FactoryNotificationBridge;
  factoryHealth?: import('../shared/factory-cli').FactoryHealthBridge;
  /** Settings › Factory › Records' Delete all and pending list; absent on older shells. */
  factoryRecords?: import('../shared/factory-records').FactoryRecordsBridge;
  factoryLaunch?: import('../shared/factory-launch').FactoryLaunchBridge;
  /** A Library tray send; absent on older shells. */
  factoryTray?: import('../shared/factory-tray').FactoryTrayBridge;
  /** The send queue: text sends to a hosted tab and the actions on queued items; absent on older shells. */
  factorySendQueue?: import('../shared/factory-send-queue').FactorySendQueueBridge;
  factoryChatDrafts?: import('../shared/factory-chat-drafts').FactoryChatDraftsBridge;
  /** The user's own terminal tabs; null off Apple silicon, absent on older shells. */
  userTerminal?: import('../shared/user-terminal').UserTerminalBridge | null;
  checkConfigured: () => Promise<{ configured: boolean; provider: string }>;
  validateProvider: (provider: string, apiKey: string, baseUrl?: string, model?: string) =>
    Promise<{ ok: boolean; error?: string }>;

  // UI Updates
  checkForUpdate: () => Promise<import('../shared/update-types').UpdateCheckSummary>;
  applyUpdate: () => Promise<boolean>;
  onUpdateStatus: (cb: (status: { phase: string; version?: string; currentVersion?: string; downloadUrl?: string }) => void) => () => void;
  awaitBootReady: () => Promise<{ ready: boolean }>;
  skipLaunchUpdate?: () => Promise<void>;
  drainUpdateJournal: () => Promise<import('../shared/update-journal-types').UpdatePhaseEntry[]>;
  setScheduleKeepAwake?: (active: boolean) => Promise<void>;
  ackUpdateJournal: (ids: string[]) => Promise<void>;
  getUpdateState: () => Promise<import('../shared/update-coordinator').UpdateCoordinatorState>;
  onUpdateState: (cb: (state: import('../shared/update-coordinator').UpdateCoordinatorState) => void) => () => void;
  applyUpdates: (options?: { force?: boolean; action?: import('../shared/update-coordinator').UpdateAction }) => Promise<import('../shared/restart-confirmation').RestartRequestResult>;
  getShellUpdate: () => Promise<{ available: boolean; currentVersion?: string; latestVersion?: string; downloadUrl?: string | null }>;
  getShellAutoUpdate: () => Promise<ShellAutoUpdateSnapshot>;
  checkShellAutoUpdate: () => Promise<ShellAutoUpdateSnapshot>;
  downloadShellAutoUpdate: () => Promise<ShellAutoUpdateSnapshot>;
  installShellAutoUpdate: () => Promise<boolean>;
  onShellAutoUpdate: (cb: (snapshot: ShellAutoUpdateSnapshot) => void) => () => void;

  getPlatform: () => string;
  getUIVersion: () => Promise<{ app: string; ui: string | null; source: 'ota' | 'bundled'; buildKind?: string }>;
  openExternal: (url: string) => Promise<void>;
  openPath: (path: string) => Promise<{ ok: boolean; reason?: string }>;
  supportsLibraryAttachmentActions?: boolean;
  actOnLibraryAttachment: (id: string, action: import('../shared/library-attachment').LibraryFileAction) => Promise<import('../shared/library-attachment').LibraryFileProblem | null>;
  /* Writes the window's local storage to disk now, so a Library draft outlives a force-quit. */
  flushLibraryDrafts?: () => Promise<void>;
  showItemInFolder: (path: string) => Promise<{ ok: boolean; reason?: string }>;
  pickCodeFolder: (options?: import('../shared/code-folder-pick').CodeFolderPickOptions) => Promise<import('../shared/code-folder-pick').CodeFolderPickResult>;
  serverInfo: () => Promise<import('../shared/server-status').ServerState & { port: number; origin: string }>;
  serverStart: (opts?: import('../shared/server-status').ServerStartOptions) => Promise<import('../shared/server-status').ServerControlResult>;
  onServerState: (cb: (state: import('../shared/server-status').ServerState) => void) => () => void;
  serverStop: () => Promise<import('../shared/server-status').ServerControlResult>;
  serverDiagnostics: () => Promise<import('../shared/server-status').ServerDiagnostics>;
  /** Absent on shells that cannot act on a data store the backend would not
   *  open; see `canRecoverDataStore` in platform/host.ts. */
  dataStoreStartFresh?: () => Promise<import('../shared/data-store-recovery').DataStoreStartFreshResult>;
  dataStoreUpgrade?: () => Promise<import('../shared/data-store-recovery').DataStoreUpgradeResult>;
  quitApp?: () => Promise<void>;
  oauthConnect: (opts:
    | { engine: string; name?: string }
    | { authUrl: string; tokenUrl: string; clientId: string; clientSecret?: string; scopes: string[]; extraAuthParams?: Record<string, string>; redirectPort?: number }
  ) => Promise<{
    ok: boolean;
    code?: 'oauth_credentials_missing';
    reason?: string;
    name?: string;
    account_email?: string;
    refresh_token?: string;
    access_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
  }>;
  oauthCancel: () => Promise<boolean>;
  keychainRevoke: (opts: { engine: string; name: string; accountEmail: string }) => Promise<{ ok: boolean; reason?: string }>;
  setConnectionAccessMode?: (opts: { engine: string; name: string; accessMode: string }) => Promise<{ ok: boolean; access_mode?: string; status?: number; reason?: string }>;
  customMcpAvailable?: () => Promise<boolean>;
  customMcpConnect?: (opts: import('./platform/host').CustomMcpConnectOpts) => Promise<import('./platform/host').CustomMcpConnectResult>;
  customMcpSummary?: (opts: { id: string }) => Promise<import('./platform/host').CustomMcpSummaryResult>;
  customMcpTools?: (opts: { id: string }) => Promise<import('./platform/host').CustomMcpToolsResult>;
  customMcpSetTools?: (opts: { id: string; tools: string[] }) => Promise<import('./platform/host').CustomMcpSetToolsResult>;
  customMcpReconnect?: (opts: { id: string; confirmedLoginHosts?: string[] }) => Promise<import('./platform/host').CustomMcpReconnectResult>;
  customMcpDisconnect?: (opts: { id: string }) => Promise<import('./platform/host').CustomMcpDisconnectResult>;
  notionSearchPages?: (opts: { name: string; query: string }) => Promise<import('./platform/host').NotionPagesBridgeResult>;
  notionFetchPage?: (opts: { name: string; page: string }) => Promise<import('./platform/host').NotionPagesBridgeResult>;
  connectionToolContext?: (opts: { disabledConnections: { engine: string; name: string; datasource_id?: number }[] }) => Promise<import('./platform/host').NotionPagesBridgeResult>;
  onOAuthRefreshError: (cb: (payload: { engine: string; name: string; accountEmail: string; permanent: boolean }) => void) => () => void;
  oauthPickDriveFiles: (opts: { engine: string; name: string; accountEmail: string; fileIds?: string[]; projectName?: string }) => Promise<{
    ok: boolean;
    reason?: string;
    files?: Array<{ id: string; name: string; mimeType?: string; iconUrl?: string; url?: string; resourceKey?: string | null; projects?: string[] }>;
    newFiles?: Array<{ id: string; name: string; mimeType?: string; iconUrl?: string; url?: string; resourceKey?: string | null; projects?: string[] }>;
    failed?: Array<{ id: string; name: string; reason: string }>;
  }>;
  oauthCancelPicker: () => Promise<boolean>;
  mindshubLogin: () => Promise<{
    ok: boolean;
    reason?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  }>;
  mindshubSignup: () => Promise<{
    ok: boolean;
    reason?: string;
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  }>;
  mindshubRefresh: () => Promise<{ ok: boolean; reason?: string; access_token?: string }>;
  /** Absent on shells older than ENG-2199 — see `canPickOrganization`. */
  mindshubFinalizeChosen?: (organizationId: string) => Promise<{
    ok: boolean;
    reason?: string;
    upgradeRequired?: boolean;
    organization?: import('../shared/minds-orgs').MindsOrg;
  }>;
  mindshubFinalize: (
    organizationId?: string,
    chosenByUser?: boolean,
  ) => Promise<{
    ok: boolean;
    reason?: string;
    upgradeRequired?: boolean;
    // Referenced through `import(...)` so this stays an ambient global
    // declaration; a top-level import would turn the file into a module.
    organization?: import('../shared/minds-orgs').MindsOrg;
  }>;
  mindshubSetUserKey: (key: string) => Promise<{ ok: boolean; reason?: string }>;
  mindshubGetCachedToken: () => Promise<{ access_token: string | null }>;
  onMindsHubAuthChanged: (cb: (payload: { authenticated: boolean }) => void) => () => void;
  onMindsHubCredentialChanged?: (cb: () => void) => () => void;
  /** Whether main names a Factory account for the current store; absent on
   *  older shells. The renderer checks each value (isFactoryAccountState). */
  getFactoryAccountState?: () => Promise<unknown>;
  onFactoryAccountChanged?: (cb: (state: unknown) => void) => () => void;
  getAccessToken: () => Promise<string | null>;
  logout: () => Promise<void>;
  getUsageEventsPref?: () => Promise<{ enabled: boolean }>;
  setUsageEventsPref?: (enabled: boolean) => Promise<{ ok: boolean }>;
  getPathForFile: (file: File) => string;
}

interface ShellAutoUpdateSnapshot {
  phase: 'disabled' | 'idle' | 'checking' | 'available' | 'downloading' |
    'ready-to-install' | 'installing' | 'complete' | 'failed';
  mode: 'auto' | 'manual';
  channel: 'prod' | 'stable' | 'preview';
  currentVersion: string;
  targetVersion?: string;
  progress?: { transferred: number; total: number; percent: number; bytesPerSecond?: number };
  recoverable?: boolean;
  errorCode?: string;
  errorMessage?: string;
  disabledReason?: string;
}

declare global {
  const __PLATFORM_UI__: boolean;
  /** True for the web build (BUILD_TARGET=web), false for desktop. */
  const __WEB_BUILD__: boolean;
  /** App display version injected by Vite at build time. */
  const __APP_VERSION__: string;
  /** Short git commit hash at build time, or '' outside a repo. */
  const __GIT_HASH__: string;
  /** ISO 8601 timestamp of when the bundle was built. */
  const __BUILD_TIME__: string;
  interface Window {
    antontron: AntonTronAPI;
    /** A deployment brand's config, set by /brand/brand.js on web builds. */
    COWORK_DEPLOYMENT_BRAND?: unknown;
  }

  namespace React {
    interface CSSProperties {
      WebkitAppRegion?: string;
      WebkitBackdropFilter?: string;
      /** A custom property, such as `--cw-menu-w`, set for a stylesheet to read. */
      [custom: `--${string}`]: string | number | undefined;
    }
  }
}

export {};
