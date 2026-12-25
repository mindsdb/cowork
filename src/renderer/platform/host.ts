import type { LibraryFileAction, LibraryFileProblem } from '../../shared/library-attachment';
import { diagnostic } from '../../shared/diagnostics';
import { DEFAULT_SERVER_PORT } from '../../shared/server-port';
// Host platform abstraction for the cowork SPA.
//
// The cowork renderer ships in two shells:
//   - Electron (preload exposes window.antontron — full bridge)
//   - Web (vite SPA served by FastAPI — no bridge)
//
// Every cowork/* file MUST go through this module instead of touching
// `window.antontron` directly. This is enforced by a lint guard
// (`npm run check:cowork-purity`), which runs in CI.
//
// Web fallbacks are intentionally narrow: methods that have a sensible
// browser equivalent (openExternal → window.open) work; OS-level shell
// operations (openPath) return { ok: false, reason: 'unsupported' }
// so call sites can branch / hide affordances.

import type { MindsOrg } from '../../shared/minds-orgs';
import type { ArtifactSharePermission } from '../../shared/artifact-share-permission';
import type { InAppBrowserBridge } from '../../shared/browser-contract';
import type { FactoryWorkspaceBridge } from '../../shared/factory-workspace';
import type { FactoryNotificationBridge } from '../../shared/factory-notification-bridge';
import type { FactoryHealthBridge } from '../../shared/factory-cli';
import type { FactoryRecordsBridge } from '../../shared/factory-records';
import type { CoordinatorLineBox, PlanLineKind } from '../../shared/factory-send-queue';
import type { KeptLine } from '../../shared/factory-contract';
import { isFactoryAccountState, type FactoryAccountState } from '../../shared/factory-account';
import type { UserTerminalBridge } from '../../shared/user-terminal';
import type { CodeFolderPickOptions, CodeFolderPickResult } from '../../shared/code-folder-pick';
import type {
  ServerControlResult, ServerCrash, ServerDiagnostics, ServerStartOptions, ServerState,
} from '../../shared/server-status';
import { classifyStartFailure } from '../../shared/server-status';
import type { ComputerControlBridge } from '../../shared/computer-contract';
import type { DataStoreStartFreshResult, DataStoreUpgradeResult } from '../../shared/data-store-recovery';
import type { UpdateCheckSummary } from '../../shared/update-types';
import type { UpdatePhaseEntry } from '../../shared/update-journal-types';
import { parseCalVer, compareCalVer } from '../../shared/version';
import {
  assessShellSupport,
  MIN_MACOS_FOR_LATEST_SHELL,
  type ShellSupportVerdict,
} from '../../shared/shell-support';
import { normalizeExternalBrowserUrl } from '../../shared/external-url';
import {
  type UpdateAction,
  applyInFlight,
  checkFromSummary,
  createUpdateCoordinator,
  dispatchApplyStep,
  offerAfterCheck,
  otaOfferVersion,
  resolveApplyAction,
  shellAutoIsPending,
  type OtaStatus,
  type ShellSnapshot,
  type UpdateCoordinator,
  type UpdateCoordinatorState,
} from '../../shared/update-coordinator';
import { guardRestart, type GuardedRestartResult } from './restart-guard';
import type { LegacyStateVerdict } from '../cowork/lib/accountLocalState';
import { isMobileShell, mobileShell } from '../lib/mobileShell';
import { factoryLaunchHost, launchesInLanguage } from './factory-launch';
import { currentServerLocale } from '../lib/i18n';
import { factoryTrayHost } from './factory-tray';
import { factorySendQueueHost } from './factory-send-queue';
import { factoryChatDraftsHost } from './factory-chat-drafts';
import { factoryStartHost } from './factory-start';
import { keepScreenAwake } from '../lib/screenWakeLock';
import { CUSTOM_MCP_REDIRECT_URI } from '../../shared/custom-mcp';
import {
  beginCustomMcpSignIn,
  cancelCustomMcpSignIn,
  connectedFrom,
  CUSTOM_MCP_CONNECTION_ID,
  CUSTOM_MCP_RELAY_TIMEOUT_MS,
  CUSTOM_MCP_LISTING_TIMEOUT_MS,
  CUSTOM_MCP_REQUEST_TIMEOUT_MS,
  customMcpFailure,
  endCustomMcpSignIn,
  openLoginPage,
  unlessCancelled,
  pollCustomMcpSignIn,
  toolsFrom,
  type CustomMcpSignIn,
  type CustomMcpWebAnswer,
  type CustomMcpWebData,
} from '../cowork/lib/customMcpWebConnect';


// The release manifest (same URL main's ui-updater defaults to). Hardcoded on
// purpose: the renderer-side shell check exists precisely for shells too old to
// tell us the manifest URL over the bridge (ENG-1103).
const SHELL_MANIFEST_URL = 'https://mindsdb.github.io/antontron-releases/latest.json';

const bridge: any =
  typeof window !== 'undefined' ? (window as any).antontron : undefined;

export const isElectron: boolean = typeof bridge === 'object' && bridge !== null;
export const isWeb: boolean = !isElectron;

// Inside the mobile app (ENG-4023): a web build running in the
// iOS/Android shell's webview. Always also `isWeb`. Use it to hide what makes
// no sense on a phone (installers, "get the desktop app" offers).
export { isMobileShell, mobileShell };

// Keep the screen from locking until the returned function is called: the
// mobile app's plugin, else the browser's Screen Wake Lock, else nothing.
export { keepScreenAwake };

// Static deployment capability. The user's opt-in is intentionally owned by
// the renderer and stored per device; this flag only answers whether this
// shell is allowed to offer Code at all. Web has no bridge, so hosted Cowork
// remains unavailable until a future cloud capability is deliberately added.
export const codeModeAvailable: boolean =
  isElectron && bridge.codeModeAvailable === true;

/* The user's home folder, or '' on the web and on a shell that doesn't pass it. */
export const homeDir: string = (isElectron && bridge.homeDir) || '';
/* Step-by-step voice (ENG-5770): one spoken instruction, one macro the server picks, run in front of the person.
   Off unless the shell was started with COWORK_VOICE_STEP_MODE=1; an older shell has no flag (off). */
export const voiceStepMode: boolean = isElectron && bridge.voiceStepMode === true;

/* The voice step loop (ENG-5836 step-loop.1): each request is a goal run one decided step at a time, with the screen
   read and each step checked. Off unless the shell was started with COWORK_VOICE_LOOP=1; an older shell has no flag. */
export const voiceLoop: boolean = isElectron && bridge.voiceLoop === true;
/* The step loop over the world map and its tool API (ENG-5836, computer-map.1 and computer-api.1): the loop sends the
   map and runs the server's tool calls. Off unless the shell was started with COWORK_VOICE_COMPUTER_API=1. */
export const voiceComputerApi: boolean = isElectron && bridge.voiceComputerApi === true;
/* On that loop, which decider the server runs each round: 'simple' (route to bringing up a window or acting in the
   front one) when the shell was started with COWORK_VOICE_DECIDER=simple; '' (today's) otherwise and on older shells. */
export const voiceDecider: '' | 'simple' = isElectron && bridge.voiceDecider === 'simple' ? 'simple' : '';

/* Whether this shell may mount the sandboxed document preview frame. Web
   always may. A desktop shell may only when its preload reports exactly true,
   so an older shell, or one whose bridge omits the flag, keeps opening those
   files in the default app. */
export const supportsDocumentPreview: boolean =
  isWeb || bridge.supportsDocumentPreview === true;

/* Whether this shell gives an artifact frame only its own artifact's server
   routes, by the name it registers for the frame. An older shell, and the
   web, have no registration: their frames mount without a name. */
export const registersArtifactFrames: boolean =
  isElectron && typeof bridge.registerArtifactFrame === 'function';

/* The name to mount an artifact frame at `url` with, or null when the shell
   grants that URL nothing (it names no artifact route of the local server).
   Only where registersArtifactFrames is true. */
export function registerArtifactFrame(url: string): Promise<string | null> {
  return bridge.registerArtifactFrame(url);
}

/* Whether this shell keeps preview listener requests off proxies and out of
   the OS browser; an older shell does not, so its renderer stays off the
   listener. */
export const supportsPreviewListener: boolean =
  isElectron && bridge.supportsPreviewListener === true;

const PREVIEW_LISTENER_TTL_MS = 30_000;
let previewListenerAnswer: { promise: Promise<boolean>; at: number } | null = null;

/* Whether the server runs its preview listener (/health `preview_port`). One
   request answers every preview that asks within the TTL. A failed request
   rejects and is forgotten at once: an unknown answer must not send previews
   back to the API port, which only a server without the listener does. */
export function previewListenerAvailable(): Promise<boolean> {
  if (!supportsPreviewListener) return Promise.resolve(false);
  if (previewListenerAnswer && Date.now() - previewListenerAnswer.at < PREVIEW_LISTENER_TTL_MS) {
    return previewListenerAnswer.promise;
  }
  const entry = { at: Date.now(), promise: Promise.resolve(false) };
  entry.promise = fetchJson<{ preview_port?: unknown }>('/api/v1/health/')
    .then(({ preview_port: port }) => typeof port === 'number' && Number.isInteger(port) && port > 0)
    .catch((error) => {
      if (previewListenerAnswer === entry) previewListenerAnswer = null;
      throw error;
    });
  previewListenerAnswer = entry;
  return entry.promise;
}

export function forgetPreviewListener(): void {
  previewListenerAnswer = null;
}

/* Whether this shell hosts the in-app browser: Electron's own Chromium, shown
   natively in the browser pane. Only a desktop shell whose preload reports
   exactly true and exposes the browser bridge does, so an older shell shows no
   desktop pane. The web shows the browser router's viewer instead. */
export const supportsInAppBrowser: boolean =
  isElectron && bridge.supportsInAppBrowser === true && typeof bridge.browser === 'object' && bridge.browser !== null;

const NO_BROWSER: InAppBrowserBridge = {
  ready: async () => {},
  show: async () => ({ exists: false, drawn: false }),
  hide: async () => {},
  setBounds: async () => ({ drawn: false }),
  open: async () => {},
  back: async () => {},
  forward: async () => {},
  reload: async () => {},
  activateTab: async () => {},
  takeOver: async () => {},
  handBack: async () => {},
  answerLogin: async () => {},
  answerDownload: async () => {},
  clearData: async () => ({ ok: false }),
  onState: () => () => {},
};

/** The in-app browser's bridge, or one that does nothing where there is none. */
export const inAppBrowser: InAppBrowserBridge = supportsInAppBrowser ? bridge.browser : NO_BROWSER;

/* Main says the local server took the in-app browser's registration, so
   GET /browse/status can answer differently from then on. It never fires on
   the web, or on a shell without the in-app browser. */
export function onInAppBrowserRegistered(cb: () => void): () => void {
  if (supportsInAppBrowser && typeof bridge.onBrowserRegistered === 'function') {
    return bridge.onBrowserRegistered(cb);
  }
  return () => {};
}

/* "Talk to your Mac" (ENG-5748) and "Talk to your PC" (ENG-5822): a shell
   that ships the helper says so with exactly true and exposes the computer
   bridge. Settings shows its section only then; the floating widget runs only
   there. */
/** An unpackaged run whose computer-control helper isn't built. */
export const computerHelperMissing: boolean = isElectron && !(bridge.supportsComputerControl === true) && bridge.computerHelperMissing === true;

export const supportsComputerControl: boolean =
  isElectron && bridge.supportsComputerControl === true && typeof bridge.computer === 'object' && bridge.computer !== null;

/** The OS whose helper this shell has ("Talk to your Mac" or "Talk to your
    PC"), or null where there is none. A shell names it (ENG-5822); an older
    one doesn't, and only Mac shells had a helper then. What the words say and
    what the voice call may offer read this, never the OS itself. */
export function computerOs(): 'darwin' | 'win32' | null {
  if (!isElectron) return null;
  if (bridge.computerOs === 'darwin' || bridge.computerOs === 'win32') return bridge.computerOs;
  return isMac() ? 'darwin' : null;
}

const NO_COMPUTER: ComputerControlBridge = {
  getStatus: async () => ({
    supported: false, enabled: false, helper: 'missing', shortcut: 'ctrl+space', talk: 'none', registered: false, reason: null, stopControls: false, widgetShown: false,
    permissions: { screen: false, accessibility: false, microphone: false },
  }),
  refresh: async () => NO_COMPUTER.getStatus(),
  setShortcut: async () => NO_COMPUTER.getStatus(),
  openPrivacy: async () => {},
  requestPermission: async () => NO_COMPUTER.getStatus(),
  onStatus: () => () => {},
  onOpenSettings: () => () => {},
  onWidgetEvent: () => () => {},
  onTalk: () => () => {},
  answerConfirm: () => {},
  setPill: () => {},
  submitText: async () => false,
  turnEnded: () => {},
  turnActivity: () => {},
  setTrayLabels: () => {},
  orbMenu: () => {},
  dock: async () => ({ ok: false }),
  cancelTurn: () => {},
  callControl: () => {},
  setVoiceAvailable: () => {},
  onCallControl: () => () => {},
  reportCallState: () => {},
  onAntonRequest: () => () => {},
};

/** The computer-control bridge, or one that does nothing where there is none. */
export const computerControl: ComputerControlBridge = supportsComputerControl ? bridge.computer : NO_COMPUTER;

// ---- Platform identity --------------------------------------------------

export type PlatformId = 'darwin' | 'win32' | 'linux' | 'web';

export function getPlatform(): PlatformId {
  if (isElectron && typeof bridge.getPlatform === 'function') {
    const p = bridge.getPlatform();
    if (p === 'darwin' || p === 'win32' || p === 'linux') return p;
  }
  return 'web';
}

export function isMac(): boolean {
  return getPlatform() === 'darwin';
}

// ---- API origin / OAuth redirect ---------------------------------------

// Where the cowork SPA addresses its FastAPI backend.
//   Electron (file:// or app://) → loopback at the port main resolved for
//     THIS OS user and handed us via preload (ENG-439). Falls back to the
//     legacy fixed port only if the bridge didn't supply one.
//   Web (http(s)://...)          → same origin (FastAPI serves the SPA).
export function getApiOrigin(): string {
  if (typeof window === 'undefined') return '';
  const protocol = window.location?.protocol;
  if (protocol === 'file:' || protocol === 'app:') {
    const port = isElectron && typeof bridge.serverPort === 'number' ? bridge.serverPort : DEFAULT_SERVER_PORT;
    return `http://127.0.0.1:${port}`;
  }
  return window.location.origin;
}

// Endpoint an outbound Code runtime connects to. In packaged Electron this
// matches getApiOrigin(); in Vite development the renderer itself lives on
// :5173, so use the actual sidecar port instead of handing a runtime the UI
// dev-server address. Hosted Code uses the current HTTPS origin.
export function getCodeControlPlaneOrigin(): string {
  if (isElectron) {
    if (typeof bridge.codeControlPlaneOrigin === 'string') {
      try {
        const configured = new URL(bridge.codeControlPlaneOrigin);
        if (
          (configured.protocol === 'http:' || configured.protocol === 'https:')
          && !configured.username
          && !configured.password
          && (configured.pathname === '/' || configured.pathname === '')
          && !configured.search
          && !configured.hash
        ) {
          return configured.origin;
        }
      } catch {
        // Fall through to the private local sidecar. The connection UI will
        // explain that loopback cannot be reached by another computer.
      }
    }
    const port = typeof bridge.serverPort === 'number' ? bridge.serverPort : DEFAULT_SERVER_PORT;
    return `http://127.0.0.1:${port}`;
  }
  return getApiOrigin();
}

// True when the FastAPI backend the SPA talks to lives on THIS machine
// (loopback). The deciding factor for "can I open a server-side file
// path locally?" — a server-returned filesystem path is only openable
// via the OS shell when the server is the local one. When the desktop
// app is pointed at a REMOTE Anton server, those paths live on that box,
// so callers must fetch the file over HTTP (the artifact `serveUrl`)
// instead of `openPath`. (Web's window.location.origin can itself be
// localhost in dev — callers still gate on `isElectron` since the web
// shell has no `openPath` regardless.)
export function isLocalApiOrigin(): boolean {
  try {
    const origin = getApiOrigin();
    if (!origin) return false;
    const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

// In Electron, OAuth runs through a loopback server spawned by main —
// there is no fixed redirect URI to register, so this returns null and
// callers should use oauthConnect() for the IPC PKCE flow instead.
//
// In web, OAuth must use a server-side redirect — this returns the
// stable callback URL the FastAPI backend exposes for that integration.
export function getOAuthRedirectUri(integration: string): string | null {
  if (isElectron) return null;
  return `${getApiOrigin()}/api/v1/oauth/callback/${integration}`;
}

// ---- Server lifecycle ---------------------------------------------------
//
// In Electron, main owns the FastAPI subprocess and exposes start/stop/info.
// In web, the FastAPI process IS the host — start/stop are meaningless;
// info reports the live origin so UI can render "running" state correctly.

export interface ServerInfo extends ServerState {
  port: number | null;
  origin: string;
}

export async function serverInfo(): Promise<ServerInfo> {
  if (isElectron && typeof bridge.serverInfo === 'function') {
    const info = await bridge.serverInfo();
    return {
      running: !!info?.running,
      starting: !!info?.starting,
      restarting: !!info?.restarting,
      stopping: !!info?.stopping,
      port: info?.port ?? null,
      origin: info?.origin || `http://127.0.0.1:${info?.port ?? DEFAULT_SERVER_PORT}`,
    };
  }
  return {
    running: true,
    starting: false,
    restarting: false,
    stopping: false,
    port: window.location.port ? Number(window.location.port) : null,
    origin: window.location.origin,
  };
}

export async function serverStart(opts?: ServerStartOptions): Promise<ServerControlResult> {
  if (isElectron && typeof bridge.serverStart === 'function') {
    return bridge.serverStart(opts);
  }
  return { running: false, error: 'unsupported' };
}

/* Whether main sends the sidecar's state through onServerState. When it does,
   that state alone says whether the backend runs, and a slow /health answer
   no longer reads as a dead backend. False on the web, and on an older shell
   that an OTA renderer runs on, whose preload has no such push. */
export const pushesServerState: boolean = isElectron && typeof bridge.onServerState === 'function';

/* Main sends the sidecar's state on every change, a crash and an automatic
   restart included. It never fires on the web, which has no sidecar. */
export function onServerState(cb: (state: ServerState) => void): () => void {
  if (pushesServerState) return bridge.onServerState(cb);
  return () => {};
}

export async function serverStop(): Promise<ServerControlResult> {
  if (isElectron && typeof bridge.serverStop === 'function') {
    return bridge.serverStop();
  }
  return { running: false, error: 'unsupported' };
}

export type { ServerControlResult, ServerCrash, ServerDiagnostics, ServerStartOptions };

/* The one place the window classifies a failed start. A shell that predates
   the `data-store` kind reports that start as `exited` with the server's
   refusal line in `lastError`, and no code or path; classifyStartFailure
   reads the kind and the code from that line, so every screen that calls
   this sees the same answer on every shell. */
export async function serverDiagnostics(): Promise<ServerDiagnostics> {
  if (isElectron && typeof bridge.serverDiagnostics === 'function') {
    const reported = await bridge.serverDiagnostics();
    const { kind, dataStoreRefusal } = classifyStartFailure(reported);
    return {
      ...reported,
      lastErrorKind: kind,
      dataStoreRefusal,
      dataStorePath: dataStoreRefusal ? reported.dataStorePath ?? null : null,
    };
  }
  return {
    running: true,
    starting: false,
    port: window.location.port ? Number(window.location.port) : null,
    lastError: null,
    lastErrorKind: null,
    portHolderPid: null,
    lastExitCode: null,
    lastStartAt: null,
    recentLog: '',
    lastStopIntentional: null,
    lastCrash: null,
    dataStoreRefusal: null,
    dataStorePath: null,
  };
}

/**
 * Whether this shell can act on a data store the backend would not open:
 * set it aside, upgrade it, or quit. Those run in the main process, which
 * arrives only with a new installer, while this window updates without one.
 * On a shell without them the window shows the reason and no buttons. False
 * on web, which has no local data store.
 */
export function canRecoverDataStore(): boolean {
  return isElectron
    && typeof bridge.dataStoreStartFresh === 'function'
    && typeof bridge.dataStoreUpgrade === 'function'
    && typeof bridge.quitApp === 'function';
}

/** "Back up and start fresh": main renames the store's files aside and
 *  starts a server. Main refuses unless its own record says the last start
 *  failed on the data store. */
export async function dataStoreStartFresh(): Promise<DataStoreStartFreshResult> {
  if (!canRecoverDataStore()) return { ok: false, reason: 'not-a-data-store-failure' };
  return bridge.dataStoreStartFresh();
}

/** "Upgrade this data": main starts one server that upgrades the store in
 *  place. Answers like serverStart. */
export async function dataStoreUpgrade(): Promise<DataStoreUpgradeResult> {
  if (!canRecoverDataStore()) return { running: false, error: 'unsupported' };
  return bridge.dataStoreUpgrade();
}

/** Quit the app, as its menu does. A no-op where the shell has no such call. */
export async function quitApp(): Promise<void> {
  if (canRecoverDataStore()) await bridge.quitApp();
}

// ---- OS shell -----------------------------------------------------------

export async function openExternal(url: string): Promise<void> {
  if (isElectron && typeof bridge.openExternal === 'function') {
    await bridge.openExternal(url);
    return;
  }
  // Same rule the Electron main process applies: callers pass URLs read from
  // agent-writable files (an artifact's .published.json), so only http(s) may
  // reach window.open.
  const browserUrl = normalizeExternalBrowserUrl(url);
  if (browserUrl) window.open(browserUrl, '_blank', 'noopener,noreferrer');
}

export interface PendingTab {
  /**
   * Points the tab at `url`; false, leaving the tab as it is, for a URL
   * openExternal would refuse. A tab the user has closed meanwhile is left
   * closed, and that is not a failure.
   */
  navigate(url: string): boolean;
  close(): void;
}

// Web: a tab for an address known only after an await. It opens blank inside
// the click, where popup blockers allow it, and its opener is cut at once:
// `noopener` would make window.open return null and leave no tab to point at
// the address. The address passes the same scheme rule as openExternal. Null
// when the browser blocks the tab.
export function openPendingTab(): PendingTab | null {
  let tab: Window | null;
  try { tab = window.open('', '_blank'); } catch { tab = null; }
  if (!tab) return null;
  const opened = tab;
  opened.opener = null;
  return {
    navigate(url) {
      const browserUrl = normalizeExternalBrowserUrl(url);
      if (!browserUrl) return false;
      if (!opened.closed) opened.location.replace(browserUrl);
      return true;
    },
    close() {
      try { opened.close(); } catch { /* the tab is already gone */ }
    },
  };
}

// ---- The voice call's actions on this computer (ENG-5766) ---------------

/* Whether Computer control (Settings > Agent > Computer control, ENG-5748)
   is on: the voice call's steps run on its helper. Kept from main's status. */
let computerControlOn = false;
if (supportsComputerControl) {
  void computerControl.getStatus().then((status) => { computerControlOn = status.enabled === true; readVoiceRuntime(); }).catch(() => {});
  computerControl.onStatus((status) => { computerControlOn = status.enabled === true; readVoiceRuntime(); });
}

/** Whether this is a desktop shell with a computer host (an OS with the helper, the computerNav call and Computer
 *  control's bridge), whether or not Computer control is on: where the voice call works on the screen (v2's runtime).
 *  False on the web and on shells without them. */
export function computerHostHere(): boolean {
  return isElectron && computerOs() !== null && typeof bridge.computerNav === 'function' && supportsComputerControl;
}

/* Whether main runs the voice runtime (voice-v2.ts: v2's steps, the floating widgets, the feed, the planner's
   lanes): every main from ENG-5836 on, on a computer host. Asked of main directly, whatever Computer control says
   (main answers v2_state with it off), at load and again on each of Computer control's statuses, until it says
   yes: main may not take calls yet when the window first loads. An older main, which has no v2, never says yes. */
let voiceRuntimeOn = false;
const voiceRuntimeListeners = new Set<() => void>();
function readVoiceRuntime(): void {
  if (voiceRuntimeOn || !computerHostHere()) return;
  void Promise.resolve(bridge.computerNav('v2_state', {}))
    .then((answer: { on?: unknown } | null) => {
      if (answer?.on !== true || voiceRuntimeOn) return;
      voiceRuntimeOn = true;
      voiceRuntimeListeners.forEach((fn) => fn());
    })
    .catch(() => {});
}
readVoiceRuntime();

/** Whether the voice call works on the screen through main's runtime here: a desktop shell with a computer host
 *  whose main runs v2, with Computer control on (main's steps, widgets and feed all go through it, as on staging).
 *  False on the web, on older shells, and with Computer control off. */
export function voiceRuntimeHere(): boolean {
  return voiceRuntimeOn && computerStepsReady();
}

/** Calls `fn` once main is known to run its runtime (at once if it already is), whatever Computer control says;
 *  returns the unsubscribe. */
export function onVoiceRuntime(fn: () => void): () => void {
  if (voiceRuntimeOn) { fn(); return () => {}; }
  voiceRuntimeListeners.add(fn);
  return () => { voiceRuntimeListeners.delete(fn); };
}

/* Whether the voice call's steps can run here: a shell with the helper and
   the computerNav call, and Computer control on. */
function computerStepsReady(): boolean {
  return computerHostHere() && computerControlOn;
}

/** Whether the voice call may read the screen here: the same as its steps (Computer control on, with a helper). */
export function computerScreenReady(): boolean {
  return computerStepsReady();
}

/* The actions the voice operator may offer here: open an installed app,
   bring this app's own window to the front (show_cowork), and, with Computer
   control on, start a Zoom call with a contact and look at the frontmost
   window that isn't this app's (look_at_screen). Only a desktop
   shell on an OS with a helper (a Mac, a PC) whose preload has the bridge
   calls; elsewhere none.
   Operating an app is not listed: the server offers it from Computer
   control's switch, the bridge's registration, the org's switch and the
   decisions model. */
/* W1 (ENG-5836): the floating widgets' tools, offered where main's runtime runs with Computer control on (its canvas
   makes them; host.computerNav refuses their ops with it off). */
export const VOICE_WIDGET_TOOLS = ['widget_show', 'widget_close', 'widget_move', 'widget_change', 'widget_set', 'widget_minimize', 'widget_restore'];
export function computerCapabilities(): string[] {
  if (!isElectron || typeof bridge.computerAction !== 'function' || computerOs() === null) return [];
  const base = computerStepsReady() ? ['open_app', 'show_cowork', 'call_contact', 'look_at_screen'] : ['open_app', 'show_cowork'];
  return voiceRuntimeHere() ? [...base, ...VOICE_WIDGET_TOOLS] : base;
}

/** Runs open_app or show_cowork in main; resolves the sentence for the operator. */
export async function runComputerAction(action: string, args: Record<string, unknown>): Promise<string> {
  if ((action !== 'open_app' && action !== 'show_cowork') || !computerCapabilities().includes(action)) return NOT_ON_THIS_COMPUTER;
  return String(await bridge.computerAction(action, args));
}

/** What the voice operator hears where computer control doesn't run. */
const NOT_ON_THIS_COMPUTER = 'That only works in the desktop app on a Mac or a PC.';

export type ComputerNavOp = 'observe' | 'act_body' | 'confirm' | 'dismiss_confirm' | 'record' | 'screen' | 'look_at_screen' | 'apps' | 'resolve_app' | 'confirm_spoken' | 'voice_ask' | 'ask_before' | 'set_ask_before' | 'show_orb' | 'set_show_orb' | 'ask_anton_screen' | 'set_ask_anton_screen' | 'aim_stage' | 'timing' | 'turn_debug' | 'speech_debug' | 'tabs' | 'resolve_browser' | 'front_app' | 'bring_to_front' | 'go_to_window' | 'desktop' | 'clipboard' | 'attention' | 'focus_back' | 'remember_result' | 'recent_results' | 'voice_text' | 'stop_actions' | 'window_step' | 'menu_path' | 'tab_to' | 'select_option' | 'fast_step' | 'v2_state' | 'plan_given' | 'run_actions' | 'store_write' | 'store_recent' | 'feed' | 'widget_show' | 'widget_op' | 'widget_generating' | 'widget_progress' | 'widget_shows_for' | 'widget_list' | 'window_shot';

/* One operation of operate_computer's loop in main (ENG-5770): `observe`
   the app's element table (or with `window`, its window's frame), run the
   /act body /decide answered (`act_body`), show the `confirm` pill (or
   `dismiss_confirm` it), `record` a step. Resolves the main side's
   answer, or {error} where the shell can't or Computer control is off. */
export async function computerNav(op: ComputerNavOp, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!computerStepsReady()) {
    return {
      error: computerHostHere()
        ? 'Computer control is off. Tell the person: turn it on in Settings, then Agent, then Computer control, and ask again.'
        : NOT_ON_THIS_COMPUTER,
    };
  }
  return (await bridge.computerNav(op, args)) as Record<string, unknown>;
}

/* Settings › Agent › Computer control's switches that main keeps ("Ask before", the orb, asking before Anton uses
   the screen): read and saved in main whatever Computer control says, so a change made with it off (or before its
   status is known) is never dropped. Only these ops; {error} off a computer host. */
export type ComputerSettingOp = 'ask_before' | 'set_ask_before' | 'show_orb' | 'set_show_orb' | 'ask_anton_screen' | 'set_ask_anton_screen';
const COMPUTER_SETTING_OPS = new Set<string>(['ask_before', 'set_ask_before', 'show_orb', 'set_show_orb', 'ask_anton_screen', 'set_ask_anton_screen']);
export async function computerSetting(op: ComputerSettingOp, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!computerHostHere() || !COMPUTER_SETTING_OPS.has(op)) return { error: NOT_ON_THIS_COMPUTER };
  return (await bridge.computerNav(op, args)) as Record<string, unknown>;
}

/* A floating widget's page about its own window (ENG-5836): `fit` its height to the content, `close` it, `ask`
   about it (the words go to the call, else its task), `open` its task in Cowork. {ok: false} off the desktop. */
export type WidgetWindowOp = 'fit' | 'close' | 'ask' | 'open' | 'focus' | 'blur' | 'minimize' | 'move';
export async function widgetWindow(op: WidgetWindowOp, args: Record<string, unknown> = {}): Promise<{ ok: boolean }> {
  if (!isElectron || typeof bridge.widgetWindow !== 'function') return { ok: false };
  return ((await bridge.widgetWindow(op, args)) as { ok: boolean }) ?? { ok: false };
}
/** In the main window: a widget's "Ask about this" ({card, text}) or "Open in Cowork" ({card, open: true}). */
export interface WidgetAsk { card: { card_id?: string; goal_id?: string; title?: string; kind?: string }; text?: string; open?: boolean }
export function onWidgetAsk(cb: (ask: WidgetAsk) => void): () => void {
  if (isElectron && typeof bridge.onWidgetAsk === 'function') return bridge.onWidgetAsk(cb);
  return () => {};
}
/** In a widget's page: a change said by voice ({text}), to show in its ask row and send (W3). */
export function onWidgetFill(cb: (fill: { text: string; send?: boolean }) => void): () => void {
  if (isElectron && typeof bridge.onWidgetFill === 'function') return bridge.onWidgetFill(cb);
  return () => {};
}
/** In a widget's page: "minimize the widget" by voice; the page folds itself as its − does. */
export function onWidgetFold(cb: () => void): () => void {
  if (isElectron && typeof bridge.onWidgetFold === 'function') return bridge.onWidgetFold(cb);
  return () => {};
}
/** One step in a generating widget's HUD (main's voice-widgets.ts HudEntry). */
export interface HudEntry { key: string; kind: 'message' | 'skill' | 'code' | 'tool' | 'other'; icon: string; text: string; status: 'running' | 'done' | 'failed' }
export interface WidgetProgress { line?: string; entry?: HudEntry; t?: number; status?: 'running' | 'done' | 'failed'; reason?: string; overlay?: 'start'; title?: string }
/** In a generating widget's page: the task's next progress line, or its end (W4). */
export function onWidgetProgress(cb: (update: WidgetProgress) => void): () => void {
  if (isElectron && typeof bridge.onWidgetProgress === 'function') return bridge.onWidgetProgress(cb);
  return () => {};
}

export async function openPath(path: string): Promise<{ ok: boolean; reason?: string }> {
  if (isElectron && typeof bridge.openPath === 'function') {
    return bridge.openPath(path);
  }
  return { ok: false, reason: 'unsupported' };
}

export const supportsLibraryAttachmentActions = isElectron && bridge.supportsLibraryAttachmentActions === true
  && typeof bridge.actOnLibraryAttachment === 'function';

export async function actOnLibraryAttachment(id: string, action: LibraryFileAction): Promise<LibraryFileProblem | null> {
  if (isElectron && typeof bridge.actOnLibraryAttachment === 'function') return bridge.actOnLibraryAttachment(id, action);
  return 'actionFailed';
}

/* Writes the window's local storage, where the Library keeps its drafts, to
   disk now. The web build's storage needs no such write, and a failed one
   leaves the draft to Chromium's own write a few seconds later. */
export function flushLibraryDrafts(): void {
  if (isElectron && typeof bridge.flushLibraryDrafts === 'function') void bridge.flushLibraryDrafts().catch(() => {});
}

export async function showItemInFolder(path: string): Promise<{ ok: boolean; reason?: string }> {
  if (isElectron && typeof bridge.showItemInFolder === 'function') {
    return bridge.showItemInFolder(path);
  }
  return { ok: false, reason: 'unsupported' };
}

/* A shell older than the options ignores them and shows its plain dialog. */
export async function pickCodeFolder(options?: CodeFolderPickOptions): Promise<CodeFolderPickResult> {
  if (isElectron && typeof bridge.pickCodeFolder === 'function') {
    return bridge.pickCodeFolder(options);
  }
  return { ok: false, reason: 'Folder selection is available in the desktop app.' };
}

// ---- Coding mode (MVP) ---------------------------------------------------

export async function detectClaudeCode(): Promise<{ installed: boolean; path: string | null }> {
  if (isElectron && typeof bridge.detectClaudeCode === 'function') {
    return bridge.detectClaudeCode();
  }
  return { installed: false, path: null };
}

/* A desktop shell from before the delete check and the own-sign-in relaunch
   has no inspectCodingTask. Its main still relaunches a task on MindsHub and
   removes a worktree without checking for links, so the renderer never calls
   its relaunch or removal. The UI updates over the air with no floor on the
   shell's version, so a newer UI routinely runs on such a shell. */
function codingTasksNeedNewerShell(): boolean {
  return isElectron && typeof bridge.inspectCodingTask !== 'function';
}

/* Electron wraps an error a main handler throws as "Error invoking remote
   method '<channel>': Error: <message>", and the channel says nothing the
   user can act on. */
function ipcErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

/* Why main won't use a task's folder: a link on the way, a missing project
   folder, a path that isn't a folder, a task id that isn't a plain folder
   name, or a project path that isn't absolute. Mirrors TaskFolderRefusal in
   src/main/coding-workspace.ts; the renderer translates each one. */
export type CodingTaskFolderRefusal = 'link' | 'missingProject' | 'notAFolder' | 'badTaskId' | 'badProjectPath';

/* What the task view says after a relaunch starts: it resumed the saved
   conversation, or started a new one because none was found or the task has
   no worktree. Mirrors RelaunchNotice in src/main/coding-terminal.ts. */
export type CodingRelaunchNotice = 'resumed' | 'new-no-transcript' | 'new-project-folder';
export type CodingLaunchMode = 'own_login' | 'mindshub';
/* How a running session reached its model. Mirrors CodingTerminalMode in
   src/main/coding-terminal.ts: 'mindshub_revoked' says its MindsHub token was
   revoked, and 'mindshub_restarted' says Cowork's local service restarted
   since the launch. */
export type CodingTerminalMode = CodingLaunchMode | 'mindshub_revoked' | 'mindshub_restarted';
export async function getCodingTerminalMode(taskId: string): Promise<CodingTerminalMode | null> {
  if (isElectron && typeof bridge.getCodingTerminalMode === 'function') return bridge.getCodingTerminalMode(taskId);
  return null;
}

/* Why a relaunch didn't start, beyond a refused folder: no claude found, a
   Claude Code too old to resume, an unreadable record of session ids, a
   start that timed out, a terminal process that exited, was stopped or
   reported an error, or a relaunch main couldn't prepare. 'updateDesktop'
   comes only from this file, on an older desktop shell, and 'unsupported'
   only on the web. */
export type CodingStartFailure =
  | CodingTaskFolderRefusal
  | 'updateDesktop'
  | 'unsupported'
  | 'oldClaudeCode'
  | 'notInstalled'
  | 'recordUnreadable'
  | 'timedOut'
  | 'hostExited'
  | 'stopped'
  | 'managedLogin'
  | 'signedOut'
  | 'organizationKeyUnavailable'
  | 'mintFailed'
  | 'missingModel'
  | 'prepareFailed'
  | 'hostError';

/* Mirrors StartResult in src/main/coding-terminal.ts. The renderer words a
   known code itself and shows `reason`, main's English, only without one. */
export type CodingTerminalStart =
  | { readonly ok: true; readonly notice?: CodingRelaunchNotice; readonly mode?: CodingLaunchMode }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly code?: CodingStartFailure;
      readonly path?: string;
      /* Raw text no app string can translate, such as an OS error message,
         shown after the app's own sentence. */
      readonly detail?: string;
      /* With 'oldClaudeCode': the installed version and the oldest that works. */
      readonly version?: string;
      readonly minimum?: string;
    };

export async function startCodingTerminal(
  taskId: string,
  opts: { projectPath: string; mode?: CodingLaunchMode; model?: string },
  cols: number,
  rows: number,
): Promise<CodingTerminalStart> {
  if (!isElectron) return { ok: false, reason: 'unsupported', code: 'unsupported' };
  if (codingTasksNeedNewerShell() || typeof bridge.startCodingTerminal !== 'function') {
    return { ok: false, reason: 'updateDesktop', code: 'updateDesktop' };
  }
  // An own-sign-in-only shell ignores the requested mode.
  if (opts.mode === 'mindshub' && typeof bridge.getCodingTerminalMode !== 'function') {
    return { ok: false, reason: 'updateDesktop', code: 'updateDesktop' };
  }
  return bridge.startCodingTerminal(taskId, opts, cols, rows);
}

export function sendCodingTerminalInput(taskId: string, data: string): void {
  if (isElectron && typeof bridge.sendCodingTerminalInput === 'function') {
    bridge.sendCodingTerminalInput(taskId, data);
  }
}

export function resizeCodingTerminal(taskId: string, cols: number, rows: number): void {
  if (isElectron && typeof bridge.resizeCodingTerminal === 'function') {
    bridge.resizeCodingTerminal(taskId, cols, rows);
  }
}

export async function isCodingTerminalRunning(taskId: string): Promise<boolean> {
  if (isElectron && typeof bridge.isCodingTerminalRunning === 'function') {
    return bridge.isCodingTerminalRunning(taskId);
  }
  return false;
}

export async function killCodingTerminal(taskId: string): Promise<void> {
  if (isElectron && typeof bridge.killCodingTerminal === 'function') {
    await bridge.killCodingTerminal(taskId);
  }
}

export interface CodingUnheldCommit {
  readonly sha: string;
  readonly subject: string;
}

/* What deleting a Claude Code task would lose, from its worktree under
   `<projectPath>/.claude-mindshub/tasks/<taskId>/` and its branch. Mirrors
   TaskWork in src/main/coding-workspace.ts. */
export interface CodingTaskWork {
  /* The worktree folder a delete removes, or null when the task has none. */
  readonly worktree: string | null;
  /* 'claude/<taskId>' when that branch exists, else null. */
  readonly branch: string | null;
  /* Every path git status reports in the worktree. */
  readonly uncommitted: readonly string[];
  /* Every ignored entry in the worktree, a folder as one entry. */
  readonly ignored: readonly string[];
  /* At most 20, newest first, to show. */
  readonly unheldCommits: readonly CodingUnheldCommit[];
  readonly unheldCommitCount: number;
  /* The full sha of every unheld commit, which main compares to find the
     commits that appeared after the user confirmed. */
  readonly unheldShas: readonly string[];
  /* The worktree's HEAD sha, or null without a worktree. */
  readonly head: string | null;
  /* The branch's tip sha, or null when it doesn't exist. */
  readonly branchTip: string | null;
}

/* Mirrors TaskWorkCheck in src/main/coding-workspace.ts: a folder git doesn't
   treat as a worktree, or a git call that failed, with git's own words in
   `detail`. 'updateDesktop' comes only from this file, on an older desktop
   shell. */
export type CodingTaskWorkCheck =
  | { readonly ok: true; readonly work: CodingTaskWork }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly code?: CodingTaskFolderRefusal | 'notAWorktree' | 'gitFailed' | 'updateDesktop';
      readonly path?: string;
      readonly detail?: string;
    };

/* Mirrors RemoveTaskResult in src/main/coding-terminal.ts. 'newWork' kept the
   worktree and branch because work appeared after the user confirmed. The
   'worktree' step kept both, and names them when main knows them; the
   'branch' step removed the worktree and kept the branch, with
   'branchHasUnheldCommits' when the branch alone holds `count` commits.
   'updateDesktop' comes only from this file, on an older desktop shell. */
export type CodingRemoveTaskResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly step: 'newWork'; readonly newWork: CodingTaskWork }
  | {
      readonly ok: false;
      readonly step: 'worktree';
      readonly reason: string;
      readonly code?: CodingTaskFolderRefusal | 'notAWorktree' | 'stillRunning' | 'gitFailed';
      readonly path?: string;
      readonly detail?: string;
      readonly worktree?: string | null;
      readonly branch?: string | null;
    }
  | {
      readonly ok: false;
      readonly step: 'branch';
      readonly reason: string;
      readonly code?: 'gitFailed' | 'branchHasUnheldCommits';
      readonly branch: string;
      readonly count?: number;
      readonly detail?: string;
    }
  | { readonly ok: false; readonly step: 'updateDesktop' };

const NO_TASK_WORK: CodingTaskWorkCheck = {
  ok: true,
  work: {
    worktree: null,
    branch: null,
    uncommitted: [],
    ignored: [],
    unheldCommits: [],
    unheldCommitCount: 0,
    unheldShas: [],
    head: null,
    branchTip: null,
  },
};

/* The web has no worktrees, so it has nothing to lose. An older desktop shell
   can't check, and says so rather than answer "nothing to lose".
   `alsoDeleting` names the other tasks of the same delete: their branches go
   too, so main doesn't count a commit they hold as kept. */
export async function inspectCodingTask(
  taskId: string,
  projectPath: string,
  alsoDeleting: readonly string[] = [],
): Promise<CodingTaskWorkCheck> {
  if (!isElectron) return NO_TASK_WORK;
  if (codingTasksNeedNewerShell()) return { ok: false, reason: 'updateDesktop', code: 'updateDesktop' };
  return bridge.inspectCodingTask(taskId, projectPath, alsoDeleting);
}

/* Stops a Claude Code task's session and removes its worktree and branch.
   Call only after the task's conversation is deleted. `confirmed` is the work
   the delete prompt named, which main compares with the worktree once the
   session stops, or null when the user deleted under a failed check.
   `alsoDeleting` is the list the prompt's check used. An older desktop shell
   removes nothing, and the answer says so. Never throws. */
export async function removeCodingTask(
  taskId: string,
  projectPath: string,
  confirmed: CodingTaskWork | null,
  alsoDeleting: readonly string[] = [],
): Promise<CodingRemoveTaskResult> {
  if (!isElectron) return { ok: true };
  if (codingTasksNeedNewerShell() || typeof bridge.removeCodingTask !== 'function') {
    return { ok: false, step: 'updateDesktop' };
  }
  try {
    return await bridge.removeCodingTask(taskId, projectPath, confirmed, alsoDeleting);
  } catch (err) {
    return { ok: false, step: 'worktree', reason: ipcErrorMessage(err) };
  }
}

export function onCodingTerminalData(cb: (taskId: string, data: string) => void): () => void {
  if (isElectron && typeof bridge.onCodingTerminalData === 'function') {
    return bridge.onCodingTerminalData(cb);
  }
  return () => {};
}

export function onCodingTerminalExit(cb: (taskId: string, exitCode: number) => void): () => void {
  if (isElectron && typeof bridge.onCodingTerminalExit === 'function') {
    return bridge.onCodingTerminalExit(cb);
  }
  return () => {};
}

// Main-window hide/minimize (false) and show/restore/focus (true). The web
// build has no window to hide, so it never fires and stays visible.
export function onWindowVisibility(cb: (visible: boolean) => void): () => void {
  if (isElectron && typeof bridge.onWindowVisibility === 'function') {
    return bridge.onWindowVisibility(cb);
  }
  return () => {};
}

// ---- File drop / clipboard ---------------------------------------------

// In Electron, dropped files expose an OS path via webUtils. In web, the
// File object never has a real filesystem path — return null so callers
// can fall back to upload-by-content.
export function getPathForFile(file: File): string | null {
  if (isElectron && typeof bridge.getPathForFile === 'function') {
    try {
      return bridge.getPathForFile(file) || null;
    } catch {
      return null;
    }
  }
  return null;
}

// ---- App metadata -------------------------------------------------------

export async function getUIVersion(): Promise<string> {
  if (isElectron && typeof bridge.getUIVersion === 'function') {
    const v = await bridge.getUIVersion();
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object') return String(v.ui ?? v.app ?? 'unknown');
    return 'unknown';
  }
  return 'web';
}

export interface VersionInfo {
  /** Installed Electron shell (App) version — changes only when the shell
   *  relaunches into a new build (auto-update or reinstall), never over OTA. */
  app: string;
  /** OTA-activated UI bundle version, or null when running the bundled UI. */
  ui: string | null;
  /** Where the running renderer came from. */
  source: 'bundled' | 'ota' | 'web';
  /** The shell's build kind (update ring). Null on web and on legacy shells
   *  that predate the field — an OTA renderer can run on an older shell. */
  buildKind: 'dev' | 'preview' | 'stable' | 'prod' | null;
}

const BUILD_KINDS = ['dev', 'preview', 'stable', 'prod'] as const;

function normalizeBuildKind(value: unknown): VersionInfo['buildKind'] {
  return (BUILD_KINDS as readonly string[]).includes(value as string)
    ? (value as VersionInfo['buildKind'])
    : null;
}

/** Structured version facts for the unified version display (ENG-213). The
 *  renderer resolves the effective UI version as `ui ?? __APP_VERSION__`. */
export async function getVersionInfo(): Promise<VersionInfo> {
  if (isElectron && typeof bridge.getUIVersion === 'function') {
    const v = await bridge.getUIVersion();
    if (v && typeof v === 'object') {
      // Normalize across shell versions (an OTA renderer can run on an older
      // installed shell). Legacy shells return `ui: 'bundled'` (a sentinel,
      // not a version) and omit `source`. Treat that sentinel as null, and
      // when `source` is absent infer OTA only if a real UI version is present.
      const ui = v.ui != null && v.ui !== 'bundled' ? String(v.ui) : null;
      const source: VersionInfo['source'] =
        v.source === 'ota' || v.source === 'bundled' ? v.source : ui ? 'ota' : 'bundled';
      return { app: String(v.app ?? ''), ui, source, buildKind: normalizeBuildKind(v.buildKind) };
    }
  }
  return { app: '', ui: null, source: 'web', buildKind: null };
}

// ---- Onboarding -------------------------------------------------------
//
// The cowork SPA mounts the same arcade onboarding screens (SetupScreen
// → OnboardingScreen) under both shells. Electron handlers live in main and
// touch ~/.anton/.env directly. Web handlers are FastAPI endpoints in
// `server/routes/settings.py` that mirror the IPC shapes 1:1, so the
// React pages are shell-agnostic once they go through `host.*`.

async function fetchJson<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(init?.headers as Record<string, string> || {}) };
  // Web: attach the Keycloak token as a Bearer header so the ingress auth
  // subrequest validates the caller (mirrors cowork/api.js authFetch). Electron
  // injects the loopback token in main, so nothing is added there.
  if (isWeb) {
    const token = await getAccessToken();
    if (token) {
      const { expectedOrganizationHeaders } = await import('../cowork/lib/organizationRequestBoundary');
      headers.Authorization = `Bearer ${token}`;
      Object.assign(headers, expectedOrganizationHeaders(token));
    }
  }
  const res = await fetch(`${getApiOrigin()}${path}`, {
    ...init,
    headers,
  });
  if (isWeb) {
    const { handleOrganizationBoundaryResponse } = await import('../cowork/lib/organizationRequestBoundary');
    if (handleOrganizationBoundaryResponse(res)) {
      throw new Error('The active organization changed; reload required');
    }
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try { detail = (await res.json()).detail || detail; } catch {}
    // Preserve the HTTP status on the error so callers can distinguish the
    // expected loopback-gate 403 (ENG-817) from real failures (4xx/5xx/network).
    const err = new Error(detail) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// A hosted browser can never use `/settings/raw`: it's restricted to loopback
// (403) and refused outright in org mode (501). Both are expected, and the DB is
// the authoritative store, so reads/writes degrade instead of aborting boot.
// Any other status is a real error and must propagate.
function isExpectedRawGateStatus(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  return status === 403 || status === 501;
}

export async function readSettings(): Promise<Record<string, string>> {
  if (isElectron && typeof bridge.readSettings === 'function') {
    return bridge.readSettings();
  }
  try {
    return await fetchJson('/api/v1/settings/raw');
  } catch (e) {
    if (isExpectedRawGateStatus(e)) return {};
    throw e;
  }
}

export async function saveSettings(content: string): Promise<boolean> {
  if (isElectron && typeof bridge.saveSettings === 'function') {
    return bridge.saveSettings(content);
  }
  // `false` means "not persisted to the dotenv", not "onboarding failed".
  try {
    await fetchJson('/api/v1/settings/raw', { method: 'POST', body: JSON.stringify({ content }) });
    return true;
  } catch (e) {
    if (isExpectedRawGateStatus(e)) return false;
    throw e;
  }
}

export async function restartServer(): Promise<void> {
  if (isElectron && typeof bridge.restartServer === 'function') {
    await bridge.restartServer();
  }
  // Web deployments don't need a restart — the server reads .env on
  // each request in that context.
}

export const factoryStart = factoryStartHost(isElectron ? bridge.factoryStart : undefined);
export const factoryLaunch = launchesInLanguage(factoryLaunchHost(isElectron ? bridge.factoryLaunch : undefined), currentServerLocale);
export const factoryTray = factoryTrayHost(isElectron ? bridge.factoryTray : undefined);
export const factorySendQueue = factorySendQueueHost(isElectron ? bridge.factorySendQueue : undefined);
export async function deliverFactoryMail(sessionId: string, mailBatchId: string) {
  return factorySendQueue.deliverMail?.(sessionId, mailBatchId) ?? { kind: 'failed', failure: 'unavailable' } as const;
}
export const factoryChatDrafts = factoryChatDraftsHost(isElectron ? bridge.factoryChatDrafts : undefined);

/* Types the fixed Sign off line into the hosted tab of `sessionId`, for the
   person's Sign off on the answered sign-off `askId`. */
export async function deliverFactorySignOff(sessionId: string, askId: string, line?: 'skill_stop') {
  if (!factorySendQueue.deliverSignOff) return { kind: 'failed', failure: 'unavailable' } as const;
  return line ? factorySendQueue.deliverSignOff(sessionId, askId, line) : factorySendQueue.deliverSignOff(sessionId, askId);
}

/* Types the line of the user's answer to a Codex tab writer's plan, its
   approval or Keep planning (`line`), into the hosted tab of `sessionId`,
   for the answered plan `askId`. */
export async function deliverFactoryPlanLine(sessionId: string, askId: string, line: PlanLineKind) {
  return factorySendQueue.deliverPlanLine?.(sessionId, askId, line) ?? { kind: 'failed', failure: 'unavailable' } as const;
}

/* Types a kept card's Ask again or Answer (`kept`) into the hosted tab of
   `sessionId`, for the kept card `askId`. The sidecar builds the line when
   desktop main writes the send record. */
export async function answerFactoryKeptAsk(sessionId: string, askId: string, kept: KeptLine) {
  return factorySendQueue.answerKept?.(sessionId, askId, kept) ?? { kind: 'failed', failure: 'unavailable' } as const;
}

/* Types the coordinator line of `box` for the work item or to-do
   `workItemId` into the coordinator's hosted tab of `sessionId`. Desktop main
   builds the line from the id. */
export async function askFactoryCoordinator(sessionId: string, box: CoordinatorLineBox, workItemId: string) {
  return factorySendQueue.askCoordinator?.(sessionId, box, workItemId) ?? { kind: 'failed', failure: 'unavailable' } as const;
}

/* Desktop layout storage and native tab-close events, when supported by the shell. */
export const factoryWorkspace: FactoryWorkspaceBridge | null = (isElectron ? bridge.factoryWorkspace : undefined) ?? null;
export const factoryNotifications: FactoryNotificationBridge | null = (isElectron ? bridge.factoryNotifications : undefined) ?? null;
export const factoryHealth: FactoryHealthBridge | null = (isElectron ? bridge.factoryHealth : undefined) ?? null;
/* Settings › Factory › Records' Delete all and pending list, and the Agents
   list's word that a row's delete removed an agent's records, or null where
   no shell answers them: the web build, tests, and an older shell. */
export const factoryRecords: FactoryRecordsBridge | null = (isElectron ? bridge.factoryRecords : undefined) ?? null;

/* The user's own terminal tabs, or null where no shell runs them: the web
   build, tests, an older shell, and any Mac without Apple silicon. */
export const userTerminal: UserTerminalBridge | null = (isElectron ? bridge.userTerminal : undefined) ?? null;

export interface InstallStatus {
  antonInstalled: boolean;
  serverDepsReady: boolean;
}

export async function checkInstall(): Promise<InstallStatus> {
  if (isElectron && typeof bridge.checkInstall === 'function') {
    return bridge.checkInstall();
  }
  return fetchJson('/api/v1/settings/install-status');
}

export async function checkConfigured(): Promise<{
  configured: boolean;
  provider: string;
  // Electron is desktop by definition, so the bridge path leaves this false.
  orgMode?: boolean;
  // Only a server that runs live apps reports them; the bridge path never does.
  liveApps?: boolean;
  // Only a server that issues signed draft links reports them; the bridge
  // path never does.
  draftLinks?: boolean;
  // Only a server that lets owners publish public websites reports them; the
  // bridge path never does.
  artifactWebsites?: boolean;
  // Present only when /health reports it; lib/docsEnabled.ts decides what
  // its absence (an older server, the bridge) means.
  docsEnabled?: boolean;
}> {
  if (isElectron && typeof bridge.checkConfigured === 'function') {
    return bridge.checkConfigured();
  }
  // Web: read config_ready from /health — the SAME signal the in-app chat gate
  // uses — so onboarding-vs-app routing can't disagree with the chat gate.
  // `orgMode` separates a hosted org deployment from an authenticated
  // standalone one; config_ready can't express that.
  const h = await fetchJson('/api/v1/health/') as {
    config_ready?: boolean;
    provider?: string;
    org_mode?: boolean;
    live_apps?: boolean;
    draft_links?: boolean;
    artifact_websites?: boolean;
    docs_enabled?: unknown;
  };
  return {
    configured: Boolean(h.config_ready),
    provider: h.provider ?? '',
    orgMode: Boolean(h.org_mode),
    liveApps: h.live_apps === true,
    draftLinks: h.draft_links === true,
    artifactWebsites: h.artifact_websites === true,
    ...(typeof h.docs_enabled === 'boolean' ? { docsEnabled: h.docs_enabled } : {}),
  };
}

let bootReady: Promise<void> | null = null;
let bootSettled = false;

// Hold here until main reports the boot sequence has settled — the sidecar start
// decision plus the boot-time update poll (ENG-749). The caller stays on the
// loading screen across this await, so a boot update can't first flash the chat
// UI in a server-down state. The renderer deliberately races no timeout of its
// own: main resolves on the poll's real completion (see boot-gate.ts), and a
// shorter renderer cap could release the gate mid-reinstall. Web has no bridge →
// resolves at once; `.catch` guards an IPC-level rejection.
export async function awaitBootReady(): Promise<void> {
  if (!(isElectron && typeof bridge.awaitBootReady === 'function')) return;
  bootReady ??= Promise.resolve(bridge.awaitBootReady()).catch(() => {}).then(() => {
    // Legacy shells can finish a failed boot install without sending a terminal
    // progress event. Release that progress before handing off to the chat UI.
    bootSettled = true;
    if (!legacyReloadsInFlight && fallbackCoordinator && applyInFlight(fallbackCoordinator.getInput().otaApply)) {
      fallbackCoordinator.feed({ otaApply: null });
    }
  });
  await bootReady;
}

/** Open the app while an app update is still downloading. */
export async function skipLaunchUpdate(): Promise<void> {
  if (isElectron && typeof bridge.skipLaunchUpdate === 'function') await bridge.skipLaunchUpdate();
}

export async function validateProvider(
  provider: string,
  apiKey: string,
  baseUrl?: string,
  model?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (isElectron && typeof bridge.validateProvider === 'function') {
    return bridge.validateProvider(provider, apiKey, baseUrl, model);
  }
  return fetchJson('/api/v1/settings/validate-provider', {
    method: 'POST',
    body: JSON.stringify({ provider, apiKey, baseUrl, model }),
  });
}

// ---- Setup-screen install lifecycle (Electron-only) -------------------
//
// The Setup page subscribes to a streaming install of the anton CLI +
// python deps. On web there is no install — the FastAPI host running
// this code IS the install — so each subscriber fires synthetic
// "done" events synchronously and start/cancel are no-ops.

export interface InstallStep {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped' | 'warning';
}

export async function startInstall(): Promise<void> {
  if (isElectron && typeof bridge.startInstall === 'function') {
    await bridge.startInstall();
  }
}

export async function cancelInstall(): Promise<void> {
  if (isElectron && typeof bridge.cancelInstall === 'function') {
    await bridge.cancelInstall();
  }
}

export function onInstallProgress(cb: (steps: InstallStep[]) => void): () => void {
  if (isElectron && typeof bridge.onInstallProgress === 'function') {
    return bridge.onInstallProgress(cb);
  }
  // Web: synthesise a single completed step so the steps panel renders
  // something meaningful instead of staying empty during the brief
  // pass-through.
  queueMicrotask(() => cb([{ id: 'server', label: 'Server is running', status: 'done' }]));
  return () => {};
}

export function onInstallLog(cb: (msg: string) => void): () => void {
  if (isElectron && typeof bridge.onInstallLog === 'function') {
    return bridge.onInstallLog(cb);
  }
  queueMicrotask(() => cb('Server is running.\n'));
  return () => {};
}

export function onInstallDone(cb: () => void): () => void {
  if (isElectron && typeof bridge.onInstallDone === 'function') {
    return bridge.onInstallDone(cb);
  }
  // Brief delay so the "installing" frame has a chance to render — the
  // user sees a beat of motion instead of the page snapping past Setup.
  const id = setTimeout(cb, 600);
  return () => clearTimeout(id);
}

export function onInstallError(cb: (err: string) => void): () => void {
  if (isElectron && typeof bridge.onInstallError === 'function') {
    return bridge.onInstallError(cb);
  }
  return () => {};
}

export function onInstallCancelled(cb: () => void): () => void {
  if (isElectron && typeof bridge.onInstallCancelled === 'function') {
    return bridge.onInstallCancelled(cb);
  }
  return () => {};
}

// ---- OTA updates (Electron-only) ---------------------------------------

export interface UpdateStatus {
  phase: string;
  version?: string;
  // Set on the shell (installer) update notice (phase 'shell-available',
  // ENG-849): the running shell version and the installer download URL.
  currentVersion?: string;
  downloadUrl?: string;
}

// Subscribes to update-status pushes from the main process. Returns
// an unsubscribe function. Web returns a no-op unsubscriber.
export function onUpdateStatus(cb: (status: UpdateStatus) => void): () => void {
  if (isElectron && typeof bridge.onUpdateStatus === 'function') {
    let active = true;
    const unsubscribe = bridge.onUpdateStatus((status: UpdateStatus) => {
      if (status?.phase !== 'shell-available') {
        cb(status);
        return;
      }
      void shellUpdatesBlocked().then((blocked) => {
        if (!active || blocked) return;
        try {
          cb(status);
        } catch (error) {
          diagnostic("renderer.platform.host", "WARNING", "host_update_status_callback_failed", '[host] an update status callback threw', error);
        }
      });
    });
    return () => {
      active = false;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }
  return () => {};
}

// A restart that stops the sidecar ends running turns, so main may answer
// either request below with a confirmation report instead of acting (ENG-3291).
// `guardRestart` asks the person through RestartConfirmHost and re-sends with
// `force` on a yes, so every button that reaches these two functions inherits
// the dialog. Shells older than the contract return a plain boolean, which
// passes straight through. `'cancelled'` means the person kept their tasks.
export async function applyUpdate(hooks: { onProceed?: () => void } = {}): Promise<GuardedRestartResult> {
  if (isElectron && typeof bridge.applyUpdate === 'function') {
    return guardRestart(options => bridge.applyUpdate(options), hooks);
  }
  return false;
}

// UI/server update outcomes main journaled on disk (src/main/update-journal.ts).
// Each is reported once as a PostHog `update_phase` event, then acked. Shells
// older than the journal hand out nothing, and the ack is a no-op there.
export type { UpdatePhaseEntry } from '../../shared/update-journal-types';

export async function drainUpdateJournal(): Promise<UpdatePhaseEntry[]> {
  if (isElectron && typeof bridge.drainUpdateJournal === 'function') {
    const entries = await bridge.drainUpdateJournal();
    return Array.isArray(entries) ? entries : [];
  }
  return [];
}

// Hold off system sleep while a scheduled run is in flight or about to fire
// (src/main/keep-awake.ts). A no-op on web and on shells older than the channel.
export function setScheduleKeepAwake(active: boolean): void {
  if (isElectron && typeof bridge.setScheduleKeepAwake === 'function') {
    void bridge.setScheduleKeepAwake(active);
  }
}

export async function ackUpdateJournal(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  if (isElectron && typeof bridge.ackUpdateJournal === 'function') {
    await bridge.ackUpdateJournal(ids);
  }
}

export interface ShellUpdate {
  version: string; // newest published shell (installer) CalVer
  currentVersion?: string;
  downloadUrl?: string;
}

// Resolve the shell (installer) update notice.
//
// New shells (ENG-849): pull the last-known status from main. The notice is
// normally pushed via onUpdateStatus('shell-available'), but an OTA reload
// re-mounts the renderer and drops that push; re-pulling on mount re-surfaces a
// pending reinstall.
//
// Old shells (ENG-1103): a shell that predates the getShellUpdate bridge never
// pushes or serves the notice, so a user stranded on it would never be told a
// newer app version exists — even while their UI keeps hot-updating over OTA.
// This code rides that OTA bundle, so on those shells we fall back to a
// renderer-side check: fetch the manifest ourselves and compare shellVersion
// against the installed app version. New shells never take this path (they have
// the bridge), so there's no double-notify. Web has no shell → null.
// `fresh` re-reads the manifest instead of reusing the launch-time read. The
// explicit "Check for updates" passes it, so a shell published after launch is
// reported on legacy shells too; mount-time callers share the one launch fetch.
export async function getShellUpdate(options: { fresh?: boolean } = {}): Promise<ShellUpdate | null> {
  if (isElectron && await shellUpdatesBlocked()) return null;
  if (isElectron && typeof bridge.getShellUpdate === 'function') {
    const s = await bridge.getShellUpdate();
    return s?.available && s.latestVersion
      ? { version: s.latestVersion, currentVersion: s.currentVersion, downloadUrl: s.downloadUrl ?? undefined }
      : null;
  }
  if (isElectron) return shellUpdateFromManifest(options.fresh === true);
  return null;
}

// The newest published prod shell, read straight from the release manifest
// (the CSP in index.html allows the manifest host). Shared by the ENG-1103
// reinstall notice and the ENG-1047 supported-window check, so one launch
// fetches the manifest once: a successful read is cached for the renderer's
// lifetime, a failed one is not. `fresh` starts a new read and makes it the
// cached one, for an explicit check that must see a shell published after
// launch. Fails closed to null on any fetch error or a manifest without a
// usable `shellVersion`.
let publishedShellVersion: Promise<string | null> | null = null;

function fetchPublishedShellVersion(fresh = false): Promise<string | null> {
  if (publishedShellVersion && !fresh) return publishedShellVersion;
  const attempt = (async (): Promise<string | null> => {
    try {
      const res = await fetch(SHELL_MANIFEST_URL, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      const latest = data?.shellVersion ?? data?.shell_version
        ?? (data?.shell && typeof data.shell === 'object' ? data.shell.version : undefined);
      return typeof latest === 'string' && latest ? latest : null;
    } catch {
      return null;
    }
  })();
  const cached: Promise<string | null> = attempt.then((v) => {
    // Only drop the cache if this attempt is still the cached one; a fresh
    // read that failed must not evict a good launch-time read.
    if (v === null && publishedShellVersion === cached) publishedShellVersion = null;
    return v;
  });
  publishedShellVersion = cached;
  return cached;
}

// Renderer-side shell-update check for old shells (ENG-1103). Reports a
// reinstall only when the published shell is strictly newer by CalVer than the
// installed app version — failing closed on any fetch error, missing/absent
// shellVersion, or a non-CalVer version (e.g. a dev/SemVer build). No installer
// URL is returned: computing the exact per-platform link needs the build kind,
// which an old shell doesn't expose, so the Download action falls back to the
// downloads site.
async function shellUpdateFromManifest(fresh = false): Promise<ShellUpdate | null> {
  try {
    const latest = await fetchPublishedShellVersion(fresh);
    if (!latest) return null;
    const { app: installed } = await getVersionInfo();
    const l = parseCalVer(latest);
    const i = parseCalVer(installed);
    if (!l || !i || compareCalVer(l, i) <= 0) return null;
    return { version: latest, currentVersion: installed };
  } catch {
    return null;
  }
}

// The macOS major version from Chromium's UA client hints. Shells already in
// the field cannot gain a bridge member, and the UA string is frozen at
// 10_15_7, so this is the only source an OTA bundle can read. Null off macOS
// (the value is not a macOS version there), without the API, or on an
// unparseable value. Probed once per renderer lifetime.
let macosMajorProbe: Promise<number | null> | null = null;

async function probeMacosMajor(): Promise<number | null> {
  try {
    const uaData = (navigator as Navigator & {
      userAgentData?: { getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: unknown }> };
    }).userAgentData;
    if (typeof uaData?.getHighEntropyValues !== 'function') return null;
    const { platformVersion } = await uaData.getHighEntropyValues(['platformVersion']);
    const major = Number.parseInt(String(platformVersion ?? '').split('.')[0], 10);
    return Number.isFinite(major) && major > 0 ? major : null;
  } catch {
    return null;
  }
}

export function getMacosMajor(): Promise<number | null> {
  if (getPlatform() !== 'darwin') return Promise.resolve(null);
  if (!macosMajorProbe) {
    macosMajorProbe = probeMacosMajor().then((major) => {
      if (major === null) {
        diagnostic("renderer.platform.host", "WARNING", "host_macos_version_unreadable", '[host] could not read the macOS version; shell offers stay visible');
      }
      return major;
    });
  }
  return macosMajorProbe;
}

// The newest shell needs macOS N+ and the update feed and installer refuse
// older macOS, so any shell offer there is a dead end. The check needs no
// manifest or build kind, so it holds before any verdict and on every channel.
// An unreadable macOS version never blocks.
async function shellUpdatesBlocked(): Promise<boolean> {
  const major = await getMacosMajor();
  return major !== null && major < MIN_MACOS_FOR_LATEST_SHELL;
}

function withoutShellOffer(summary: UpdateCheckSummary): UpdateCheckSummary {
  const { shellVersion: _version, shellDownloadUrl: _url, ...rest } = summary;
  return {
    ...rest,
    shellUpdateAvailable: false,
    updateAvailable: !!summary.uiUpdateAvailable || !!summary.serverUpdateAvailable,
  };
}

function idleWhenBlocked(snapshot: ShellAutoUpdateSnapshot, blocked: boolean): ShellAutoUpdateSnapshot {
  return blocked ? { ...snapshot, phase: 'idle' } : snapshot;
}

// Is the installed shell inside the supported desktop window (ENG-1047)?
//
// Runs in the UI bundle on purpose: it is the only code that reaches shells
// already installed, which keep only the manifest fields they know and never
// learn a new floor any other way. Reads the installed shell version over the
// bridge and the newest published shell from the live manifest, then applies
// the pure rule in src/shared/shell-support.ts. Null — show nothing — on web,
// when a version it needs cannot be read, or on any error. Stable and preview
// shells never load OTA bundles, so a `not-applicable` verdict for them is
// belt and braces (see assessShellSupport).
export async function getShellSupport(): Promise<ShellSupportVerdict | null> {
  if (!isElectron) return null;
  try {
    const info = await getVersionInfo();
    if (info.source === 'web') return null;
    const latest = await fetchPublishedShellVersion();
    if (!latest) return null;
    return assessShellSupport({
      shellVersion: info.app,
      latestShellVersion: latest,
      source: info.source,
      buildKind: info.buildKind,
      macosMajor: await getMacosMajor(),
    });
  } catch {
    return null;
  }
}

function mergeShellUpdate(
  summary: UpdateCheckSummary,
  shell: ShellUpdate | null,
): UpdateCheckSummary {
  if (!shell) return summary;
  return {
    ...summary,
    ok: true,
    offline: false,
    updateAvailable: true,
    shellUpdateAvailable: true,
    shellVersion: shell.version,
    ...(shell.downloadUrl ? { shellDownloadUrl: shell.downloadUrl } : {}),
  };
}

export type ShellAutoUpdateSnapshot = ShellSnapshot;

const DISABLED_SHELL_AUTO_UPDATE: ShellAutoUpdateSnapshot = {
  phase: 'disabled',
  mode: 'manual',
  channel: 'preview',
  currentVersion: '',
  disabledReason: 'unavailable',
};

export async function getShellAutoUpdate(): Promise<ShellAutoUpdateSnapshot> {
  if (isElectron && typeof bridge.getShellAutoUpdate === 'function') {
    const snapshot = await bridge.getShellAutoUpdate();
    return idleWhenBlocked(snapshot, await shellUpdatesBlocked());
  }
  return DISABLED_SHELL_AUTO_UPDATE;
}

export function onShellAutoUpdate(cb: (snapshot: ShellAutoUpdateSnapshot) => void): () => void {
  if (isElectron && typeof bridge.onShellAutoUpdate === 'function') {
    let active = true;
    // Chained so snapshots reach cb in the order they arrived.
    let queue: Promise<void> = Promise.resolve();
    const unsubscribe = bridge.onShellAutoUpdate((snapshot: ShellAutoUpdateSnapshot) => {
      queue = queue.then(async () => {
        const blocked = await shellUpdatesBlocked();
        if (!active) return;
        try {
          cb(idleWhenBlocked(snapshot, blocked));
        } catch (error) {
          diagnostic("renderer.platform.host", "WARNING", "host_shell_auto_update_callback_failed", '[host] a shell auto-update callback threw', error);
        }
      });
    });
    return () => {
      active = false;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }
  return () => {};
}

export async function checkShellAutoUpdate(): Promise<ShellAutoUpdateSnapshot> {
  if (isElectron && typeof bridge.checkShellAutoUpdate === 'function') {
    const snapshot = await bridge.checkShellAutoUpdate();
    return idleWhenBlocked(snapshot, await shellUpdatesBlocked());
  }
  return DISABLED_SHELL_AUTO_UPDATE;
}

export async function downloadShellAutoUpdate(): Promise<ShellAutoUpdateSnapshot> {
  if (isElectron && typeof bridge.downloadShellAutoUpdate === 'function') {
    const snapshot = await bridge.downloadShellAutoUpdate();
    return idleWhenBlocked(snapshot, await shellUpdatesBlocked());
  }
  return DISABLED_SHELL_AUTO_UPDATE;
}

export async function installShellAutoUpdate(hooks: { onProceed?: () => void } = {}): Promise<GuardedRestartResult> {
  if (isElectron && typeof bridge.installShellAutoUpdate === 'function') {
    return guardRestart(options => bridge.installShellAutoUpdate(options), hooks);
  }
  return false;
}

// On a shell older than UPDATE_STATE, compose the same state here from the
// legacy channels, through the same reducer.

let fallbackCoordinator: UpdateCoordinator | null = null;
let legacyReloadsInFlight = 0;
function localUpdateState(): UpdateCoordinator {
  if (!fallbackCoordinator) fallbackCoordinator = createUpdateCoordinator();
  return fallbackCoordinator;
}

function shellCarriesUpdateState(): boolean {
  return isElectron && typeof bridge.getUpdateState === 'function' && typeof bridge.onUpdateState === 'function';
}

// One bridge subscription shared by every watcher.
type UpdateStateListener = (state: UpdateCoordinatorState) => void;
let updateStateFeed: { listeners: Set<UpdateStateListener>; last: UpdateCoordinatorState | null; stop: () => void } | null = null;

function startUpdateStateFeed(): NonNullable<typeof updateStateFeed> {
  const listeners = new Set<UpdateStateListener>();
  const feed = { listeners, last: null as UpdateCoordinatorState | null, stop: () => {} };
  const publish = (state: UpdateCoordinatorState) => {
    feed.last = state;
    listeners.forEach((listener) => listener(state));
  };
  if (shellCarriesUpdateState()) {
    let cancelled = false;
    // The mount-time pull can resolve after a push. Drop older revisions; a
    // main without revisions lets a push that landed first win.
    let pushed = false;
    const isOlder = (state: UpdateCoordinatorState) => {
      const last = feed.last;
      if (!last) return false;
      if (typeof state.revision === 'number' && typeof last.revision === 'number') return state.revision < last.revision;
      return false;
    };
    Promise.resolve(bridge.getUpdateState())
      .then((state) => {
        if (cancelled || !state) return;
        if (isOlder(state)) return;
        if (pushed && (typeof state.revision !== 'number' || typeof feed.last?.revision !== 'number')) return;
        publish(state);
      })
      .catch(() => {});
    const off = bridge.onUpdateState((state: UpdateCoordinatorState) => {
      if (cancelled || isOlder(state)) return;
      pushed = true;
      publish(state);
    });
    feed.stop = () => { cancelled = true; off(); };
    return feed;
  }
  const local = localUpdateState();
  const offOta = onUpdateStatus((status) => {
    // Only the boot gate and a renderer-initiated reload tell us when legacy
    // progress ends. An unsolicited push outside either can stick forever.
    const busy = status.phase === 'downloading' || status.phase === 'reloading';
    if (busy && !legacyReloadsInFlight && (bootSettled || typeof bridge.awaitBootReady !== 'function')) return;
    local.feed({ ota: status as OtaStatus });
  });
  void awaitBootReady();
  // A push that lands before the mount-time pull is newer, and wins.
  let shellPushed = false;
  const offShell = onShellAutoUpdate((snapshot) => { shellPushed = true; local.feed({ shell: snapshot }); });
  getShellAutoUpdate().then((snapshot) => { if (!shellPushed) local.feed({ shell: snapshot }); }).catch(() => {});
  getShellUpdate()
    .then((notice) => {
      if (notice) local.feed({ shellManual: { version: notice.version, currentVersion: notice.currentVersion, downloadUrl: notice.downloadUrl ?? null } });
    })
    .catch(() => {});
  const offLocal = local.subscribe(publish);
  feed.last = local.getState();
  feed.stop = () => { offOta(); offShell(); offLocal(); };
  return feed;
}

export function watchUpdateState(cb: UpdateStateListener): () => void {
  if (!isElectron) return () => {};
  if (!updateStateFeed) updateStateFeed = startUpdateStateFeed();
  const feed = updateStateFeed;
  feed.listeners.add(cb);
  if (feed.last) cb(feed.last);
  return () => {
    feed.listeners.delete(cb);
    if (feed.listeners.size === 0 && updateStateFeed === feed) {
      updateStateFeed = null;
      feed.stop();
    }
  };
}

/** On a shell without UPDATE_APPLY the step is chosen here from the composed
 *  state and sent over that shell's own channels. */
export async function applyUpdates(hooks: { onProceed?: () => void; action?: UpdateAction } = {}): Promise<GuardedRestartResult> {
  if (!isElectron) return false;
  const named = hooks.action !== undefined ? { action: hooks.action } : {};
  if (typeof bridge.applyUpdates === 'function') {
    return guardRestart(options => bridge.applyUpdates({ ...options, ...named }), hooks);
  }
  const local = localUpdateState();
  const state = local.getState();
  return dispatchApplyStep<GuardedRestartResult>(resolveApplyAction(state, hooks.action), {
    relaunch: () => installShellAutoUpdate(hooks),
    reload: () => reloadOnOlderShell(local, otaOfferVersion(local.getInput().otaOffer), state.server.status === 'ready', hooks),
    retry: async () => {
      const snapshot = await checkShellAutoUpdate();
      local.feed({ shell: snapshot });
      return snapshot;
    },
    download: async () => {
      const snapshot = await downloadShellAutoUpdate();
      local.feed({ shell: snapshot });
      return snapshot;
    },
  });
}

/** That shell's main pushes `downloading` only for a server apply, so the
 *  composed state shows the progress from here. */
async function reloadOnOlderShell(
  local: UpdateCoordinator,
  version: string | undefined,
  asks: boolean,
  hooks: { onProceed?: () => void },
): Promise<GuardedRestartResult> {
  const showProgress = () => local.feed({ otaApply: { phase: 'downloading', ...(version ? { version } : {}) } });
  if (!asks) showProgress();
  legacyReloadsInFlight += 1;
  try {
    const result = await applyUpdate({ onProceed: () => { showProgress(); hooks.onProceed?.(); } });
    if (result === 'cancelled') local.feed({ otaApply: null });
    else if (result === false) local.feed({ otaApply: { phase: 'error', ...(version ? { version } : {}) } });
    return result;
  } catch (error) {
    local.feed({ otaApply: { phase: 'error', ...(version ? { version } : {}) } });
    throw error;
  } finally {
    legacyReloadsInFlight -= 1;
  }
}

function feedCheckSummary(summary: UpdateCheckSummary): void {
  if (shellCarriesUpdateState() || !summary.ok) return;
  const local = localUpdateState();
  local.feed({ otaOffer: offerAfterCheck(local.getInput().otaOffer, checkFromSummary(summary)) });
  // The summary's shell flag also covers an auto-updater download in flight,
  // which must not become a stale manual "Download" notice.
  if (summary.shellUpdateAvailable && summary.shellVersion && !shellAutoIsPending(local.getInput().shell)) {
    local.feed({ shellManual: { version: summary.shellVersion, downloadUrl: summary.shellDownloadUrl ?? null } });
  } else if (!summary.shellUpdateAvailable || shellAutoIsPending(local.getInput().shell)) {
    local.feed({ shellManual: null });
  }
}

// Detection only. The web app has no updater, so it resolves to "up to date".
export async function checkForUpdates(): Promise<UpdateCheckSummary> {
  const summary = await checkForUpdatesUnfiltered();
  const visible = isElectron && await shellUpdatesBlocked() ? withoutShellOffer(summary) : summary;
  feedCheckSummary(visible);
  return visible;
}

async function checkForUpdatesUnfiltered(): Promise<UpdateCheckSummary> {
  if (isElectron && typeof bridge.checkForUpdate === 'function') {
    const reply = await bridge.checkForUpdate();
    if (reply && typeof reply === 'object' && 'ok' in reply) {
      return reply;
    }

    // An OTA-updated renderer can still be hosted by an older Electron shell,
    // whose UI_UPDATE_CHECK reply predates the unified UI/server/shell summary.
    // Normalize that UI-only shape so Settings does not mistake a missing `ok`
    // field for a failed check. The old reply cannot report shell updates, so
    // merge the renderer-side manifest result as well; otherwise a manual check
    // would override the mount-time notice and incorrectly say "up to date."
    const uiUpdateAvailable = !!reply?.updateAvailable;
    const summary: UpdateCheckSummary = {
      ok: true,
      offline: false,
      updateAvailable: uiUpdateAvailable,
      uiUpdateAvailable,
      serverUpdateAvailable: false,
      shellUpdateAvailable: false,
      ...(typeof reply?.newVersion === 'string' ? { uiVersion: reply.newVersion } : {}),
    };
    return mergeShellUpdate(summary, await getShellUpdate({ fresh: true }));
  }
  const summary: UpdateCheckSummary = {
    ok: true,
    offline: false,
    updateAvailable: false,
    uiUpdateAvailable: false,
    serverUpdateAvailable: false,
    shellUpdateAvailable: false,
  };
  return isElectron
    ? mergeShellUpdate(summary, await getShellUpdate({ fresh: true }))
    : summary;
}

// ---- OAuth (Electron-only PKCE flow) -----------------------------------

export type OAuthConnectOpts =
  // extraFields carries a connector's own non-OAuth required fields declared
  // alongside browser_oauth_builtin (e.g. Google Ads' developer_token) —
  // persisted into the saved connection's values, same as the web redirect
  // flow's extraFields already does via startConnectorOAuth.
  | { engine: string; name?: string; extraFields?: Record<string, string> }
  | { authUrl: string; tokenUrl: string; clientId: string; clientSecret?: string; scopes: string[]; extraAuthParams?: Record<string, string>; redirectPort?: number; tokenAuthStyle?: 'body' | 'basic' };

export interface OAuthConnectResult {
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
}

// Electron: spawns a loopback PKCE flow via the main process and
// returns the resulting tokens.
// Web: not supported — callers should use getOAuthRedirectUri() and a
// server-side redirect flow instead.
export async function oauthConnect(opts: OAuthConnectOpts): Promise<OAuthConnectResult> {
  if (isElectron && typeof bridge.oauthConnect === 'function') {
    return bridge.oauthConnect(opts);
  }
  return { ok: false, reason: 'OAuth IPC flow is Electron-only — use redirect-based OAuth in web.' };
}

export async function keychainRevoke(engine: string, name: string, accountEmail: string): Promise<{ ok: boolean; reason?: string }> {
  if (isElectron && typeof bridge.keychainRevoke === 'function') {
    return bridge.keychainRevoke({ engine, name, accountEmail });
  }
  return { ok: false, reason: 'keychainRevoke is Electron-only.' };
}

// Desktop only: main holds the app secret the server requires for this change.
// Null when this shell predates the bridge, so the caller makes the request itself.
export async function setConnectionAccessMode(
  engine: string,
  name: string,
  accessMode: string,
): Promise<{ ok: boolean; access_mode?: string; status?: number; reason?: string } | null> {
  if (isElectron && typeof bridge.setConnectionAccessMode === 'function') {
    return bridge.setConnectionAccessMode({ engine, name, accessMode });
  }
  return null;
}

// Custom MCP servers added by URL. Desktop: main logs in and holds the keychain
// entries. Web: cowork-server's org-mode routes, with auth holding the login.
// An older shell answers a refusal object.
export type CustomMcpFailure = { ok: false; code: string; reason: string };
export type CustomMcpHostsToConfirm = { ok: false; code: 'confirm_login_hosts'; loginHosts: string[] };
export interface CustomMcpConnectOpts {
  label: string;
  url: string;
  clientId?: string;
  clientSecret?: string;
  confirmedLoginHosts?: string[];
}
export type CustomMcpConnectResult =
  | { ok: true; id: string; label: string; serverUrl: string; toolsOn: number; toolsUnavailable: boolean }
  | CustomMcpHostsToConfirm
  | CustomMcpFailure;
// `usable` and `reason` come from the web only; desktop leaves them out.
export interface CustomMcpTool {
  name: string;
  description: string;
  readOnly: boolean;
  allowed: boolean;
  usable?: boolean;
  reason?: string | null;
}
export type CustomMcpSummaryResult = { ok: true; label: string; serverUrl: string } | CustomMcpFailure;
// `revision` (web only) names the list these tools came from; a switch save sends it back.
export type CustomMcpToolsResult =
  | { ok: true; tools: CustomMcpTool[]; stale?: boolean; staleCode?: string; revision?: number }
  | CustomMcpFailure;
// `saved` and `revision` (web only) are the list as the server stored it.
export type CustomMcpSetToolsResult = { ok: true; tools: string[]; saved?: CustomMcpTool[]; revision?: number } | CustomMcpFailure;
export type CustomMcpReconnectResult = { ok: true } | CustomMcpHostsToConfirm | CustomMcpFailure;
export type CustomMcpDisconnectResult = { ok: true; revoked: boolean } | CustomMcpFailure;
export type CustomMcpFinishResult = { ok: true; name: string } | CustomMcpFailure;

const CUSTOM_MCP_UNAVAILABLE: CustomMcpFailure = { ok: false, code: 'unavailable', reason: 'Custom MCP servers need the desktop app.' };
const CUSTOM_MCP_ROUTES = '/api/v1/connectors/custom-mcp';

/** Settles as `promise` does, or rejects once `signal` aborts, so a wait that
 *  never settles still ends at the request's deadline. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException('aborted', 'AbortError'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** One request to cowork-server's custom MCP routes with the member's token.
 *  Bounded by its own timer and given no other abort signal, so Cancel never
 *  lifts the bound. Never rejects. */
async function customMcpRequest(
  method: string, path: string, timeoutMs: number, body?: unknown,
): Promise<CustomMcpWebAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    // A Keycloak refresh can hang; the request's deadline covers it too.
    const token = await untilAborted(getAccessToken(), controller.signal);
    if (token) {
      const { expectedOrganizationHeaders } = await import('../cowork/lib/organizationRequestBoundary');
      headers.Authorization = `Bearer ${token}`;
      Object.assign(headers, expectedOrganizationHeaders(token));
    }
    const res = await fetch(`${getApiOrigin()}${CUSTOM_MCP_ROUTES}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const { handleOrganizationBoundaryResponse } = await import('../cowork/lib/organizationRequestBoundary');
    if (handleOrganizationBoundaryResponse(res)) return { ok: false, code: 'organization_changed', reason: '' };
    let data: CustomMcpWebData = null;
    if (res.status !== 204) {
      try {
        data = await res.json();
      } catch {
        // A success is only as good as its body; a refusal still has its status.
        if (res.ok) return { ok: false, code: controller.signal.aborted ? 'timeout' : 'unreadable_response', reason: '' };
      }
    }
    return res.ok ? { ok: true, data } : customMcpFailure(res.status, data);
  } catch (err) {
    return { ok: false, code: controller.signal.aborted ? 'timeout' : 'unreachable', reason: (err as Error)?.message || '' };
  } finally {
    clearTimeout(timer);
  }
}

// A name like `..` would leave the connection's path once fetch normalizes it.
const NOT_A_CONNECTION = Object.freeze({ ok: false as const, code: 'not_found', reason: '' });

function connectionPath(id: string): string | null {
  return CUSTOM_MCP_CONNECTION_ID.test(id) ? `/connections/${id}` : null;
}

// A blocked pop-up is known at the click; refuse before auth stores a sign-in no page can finish.
const POPUP_BLOCKED = Object.freeze({ ok: false as const, code: 'popup_blocked', reason: '' });

/** The sign-in after a start or reconnect answered `pending`: the login page
 *  in the pop-up, then the status poll. Closes the pop-up, unless the sign-in
 *  failed and the pop-up shows why.
 *  After Cancel the status is read once more: a sign-in the finish page saved
 *  before it is announced, so the connections list shows it as after a success. */
async function customMcpWebSignIn(signIn: CustomMcpSignIn, started: { auth_url?: unknown; state?: unknown }): Promise<CustomMcpWebAnswer> {
  try {
    if (typeof started.state !== 'string' || !started.state) return { ok: false, code: 'unreadable_response', reason: '' };
    const opened = openLoginPage(signIn, started.auth_url);
    if (!opened.ok) return opened;
    const query = `/status?state=${encodeURIComponent(started.state)}`;
    const finished = await pollCustomMcpSignIn(signIn, () => customMcpRequest('GET', query, CUSTOM_MCP_LISTING_TIMEOUT_MS));
    if (signIn.cancelled) {
      void customMcpRequest('GET', query, CUSTOM_MCP_LISTING_TIMEOUT_MS).then((late) => {
        if (late.ok && late.data?.status === 'success') window.dispatchEvent(new CustomEvent('anton:connections-changed'));
      });
    }
    return finished;
  } finally {
    endCustomMcpSignIn(signIn);
  }
}

export async function customMcpAvailable(): Promise<boolean> {
  if (isElectron && typeof bridge.customMcpAvailable === 'function') return (await bridge.customMcpAvailable()) === true;
  if (isElectron) return false;
  const answer = await customMcpRequest('GET', '/config', CUSTOM_MCP_REQUEST_TIMEOUT_MS);
  return answer.ok && answer.data?.available === true;
}

/** The redirect address a member registers with their own client; null when unknown. */
export async function customMcpRedirectUri(): Promise<string | null> {
  if (isElectron) return CUSTOM_MCP_REDIRECT_URI;
  const answer = await customMcpRequest('GET', '/config', CUSTOM_MCP_REQUEST_TIMEOUT_MS);
  return answer.ok && typeof answer.data?.redirect_uri === 'string' ? answer.data.redirect_uri : null;
}

export async function customMcpConnect(opts: CustomMcpConnectOpts): Promise<CustomMcpConnectResult> {
  if (isElectron && typeof bridge.customMcpConnect === 'function') return bridge.customMcpConnect(opts);
  if (isElectron) return CUSTOM_MCP_UNAVAILABLE;
  // Continue is the call that can open a login page: the pop-up opens here, inside the click.
  // Cancel is offered only once this sign-in exists and ends the wait at once. The request
  // runs on; a server it still adds is announced, so the connections list shows it.
  const signIn = opts.confirmedLoginHosts ? beginCustomMcpSignIn() : null;
  if (signIn && !signIn.popup) {
    endCustomMcpSignIn(signIn);
    return POPUP_BLOCKED;
  }
  const request = customMcpRequest('POST', '/connect', CUSTOM_MCP_LISTING_TIMEOUT_MS, {
    label: opts.label,
    server_url: opts.url,
    ...(opts.clientId ? { client_id: opts.clientId } : {}),
    ...(opts.clientSecret ? { client_secret: opts.clientSecret } : {}),
    ...(opts.confirmedLoginHosts ? { confirmed_login_hosts: opts.confirmedLoginHosts } : {}),
  });
  const started = signIn ? await unlessCancelled(signIn, request) : await request;
  if (signIn?.cancelled) {
    void request.then((late) => {
      if (late.ok && late.data?.status === 'connected') window.dispatchEvent(new CustomEvent('anton:connections-changed'));
    });
  }
  if (!started.ok || started.data?.status !== 'pending' || !signIn) endCustomMcpSignIn(signIn);
  if (!started.ok) return started;
  const status = started.data?.status;
  if (status === 'confirm_login_hosts') {
    const loginHosts = Array.isArray(started.data!.login_hosts) ? started.data!.login_hosts.map(String) : [];
    return { ok: false, code: 'confirm_login_hosts', loginHosts };
  }
  const name = typeof started.data?.name === 'string' ? started.data.name : '';
  if (status === 'connected') return connectedFrom(started.data!, name);
  if (status !== 'pending' || !signIn) return { ok: false, code: 'unreadable_response', reason: '' };
  const finished = await customMcpWebSignIn(signIn, started.data!);
  return finished.ok ? connectedFrom(finished.data!, name) : finished;
}

export async function customMcpSummary(id: string): Promise<CustomMcpSummaryResult> {
  if (isElectron && typeof bridge.customMcpSummary === 'function') return bridge.customMcpSummary({ id });
  // cowork-server has no summary route; the panel shows the connection list's label.
  return CUSTOM_MCP_UNAVAILABLE;
}

export async function customMcpTools(id: string): Promise<CustomMcpToolsResult> {
  if (isElectron && typeof bridge.customMcpTools === 'function') return bridge.customMcpTools({ id });
  if (isElectron) return CUSTOM_MCP_UNAVAILABLE;
  const path = connectionPath(id);
  if (!path) return NOT_A_CONNECTION;
  const answer = await customMcpRequest('GET', `${path}/tools`, CUSTOM_MCP_LISTING_TIMEOUT_MS);
  if (!answer.ok) return answer;
  const { revision, ...result } = toolsFrom(answer.data);
  return revision === null ? result : { ...result, revision };
}

/** Saves which tools are on. On the web, `revision` is the one read with the
 *  list on screen; auth refuses it as `stale_revision` once the list changed. */
export async function customMcpSetTools(id: string, tools: string[], revision?: number): Promise<CustomMcpSetToolsResult> {
  if (isElectron && typeof bridge.customMcpSetTools === 'function') return bridge.customMcpSetTools({ id, tools });
  if (isElectron) return CUSTOM_MCP_UNAVAILABLE;
  if (revision === undefined) return { ok: false, code: 'stale_revision', reason: '' };
  const path = connectionPath(id);
  if (!path) return NOT_A_CONNECTION;
  const answer = await customMcpRequest('PUT', `${path}/tools`, CUSTOM_MCP_REQUEST_TIMEOUT_MS, { tools, tools_revision: revision });
  if (!answer.ok) return answer;
  const saved = toolsFrom(answer.data);
  const allowed = saved.tools.filter((tool) => tool.allowed).map((tool) => tool.name);
  // Only a whole stored list replaces the one on screen.
  if (!Array.isArray(answer.data?.tools) || saved.revision === null) return { ok: true, tools: allowed };
  return { ok: true, tools: allowed, saved: saved.tools, revision: saved.revision };
}

export async function customMcpReconnect(id: string, confirmedLoginHosts?: string[]): Promise<CustomMcpReconnectResult> {
  if (isElectron && typeof bridge.customMcpReconnect === 'function') {
    return bridge.customMcpReconnect({ id, ...(confirmedLoginHosts ? { confirmedLoginHosts } : {}) });
  }
  if (isElectron) return CUSTOM_MCP_UNAVAILABLE;
  // No Cancel is offered during this request; one pressed elsewhere stops before the login page.
  const path = connectionPath(id);
  if (!path) return NOT_A_CONNECTION;
  const signIn = confirmedLoginHosts ? beginCustomMcpSignIn() : null;
  if (signIn && !signIn.popup) {
    endCustomMcpSignIn(signIn);
    return POPUP_BLOCKED;
  }
  const started = await customMcpRequest('POST', `${path}/reconnect`, CUSTOM_MCP_RELAY_TIMEOUT_MS,
    confirmedLoginHosts ? { confirmed_login_hosts: confirmedLoginHosts } : {});
  if (!started.ok || started.data?.status !== 'pending' || !signIn) endCustomMcpSignIn(signIn);
  if (!started.ok) return started;
  const status = started.data?.status;
  if (status === 'confirm_login_hosts') {
    const loginHosts = Array.isArray(started.data!.login_hosts) ? started.data!.login_hosts.map(String) : [];
    return { ok: false, code: 'confirm_login_hosts', loginHosts };
  }
  if (status === 'connected') return { ok: true };
  if (status !== 'pending' || !signIn) return { ok: false, code: 'unreadable_response', reason: '' };
  const finished = await customMcpWebSignIn(signIn, started.data!);
  return finished.ok ? { ok: true } : finished;
}

export async function customMcpDisconnect(id: string): Promise<CustomMcpDisconnectResult> {
  if (isElectron && typeof bridge.customMcpDisconnect === 'function') return bridge.customMcpDisconnect({ id });
  if (isElectron) return CUSTOM_MCP_UNAVAILABLE;
  const path = connectionPath(id);
  if (!path) return NOT_A_CONNECTION;
  const answer = await customMcpRequest('DELETE', path, CUSTOM_MCP_REQUEST_TIMEOUT_MS);
  if (!answer.ok) return answer;
  // auth revokes at the server when it can and deletes the row either way; it does not say which.
  return { ok: true, revoked: false };
}

/** Web only: finishes a sign-in on the completion page, for the member signed in here. */
export async function customMcpFinish(completion: string): Promise<CustomMcpFinishResult> {
  if (isElectron) return CUSTOM_MCP_UNAVAILABLE;
  const answer = await customMcpRequest('POST', '/finish', CUSTOM_MCP_RELAY_TIMEOUT_MS, { completion });
  if (!answer.ok) return answer;
  return { ok: true, name: typeof answer.data?.name === 'string' ? answer.data.name : '' };
}

// What main returns for a Notion page search or fetch: the server's JSON, the
// server's refusal as it sent it, or main's own refusal.
export type NotionPagesBridgeResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; text: string; retryAfter: string | null }
  | { ok: false; reason: string };

// Desktop only: main holds the app secret the server requires for these. Null
// when this shell predates the bridge, so the caller makes the request itself.
export async function notionSearchPages(name: string, query: string): Promise<NotionPagesBridgeResult | null> {
  if (isElectron && typeof bridge.notionSearchPages === 'function') {
    return bridge.notionSearchPages({ name, query });
  }
  return null;
}

export async function notionFetchPage(name: string, page: string): Promise<NotionPagesBridgeResult | null> {
  if (isElectron && typeof bridge.notionFetchPage === 'function') {
    return bridge.notionFetchPage({ name, page });
  }
  return null;
}

// Desktop only: main holds the app secret the side panel's MCP tool listing
// needs. Null on the web, or when this shell predates the bridge, so the caller
// makes the request itself.
export async function connectionToolContext(
  disabledConnections: { engine: string; name: string; datasource_id?: number }[],
): Promise<NotionPagesBridgeResult | null> {
  if (isElectron && typeof bridge.connectionToolContext === 'function') {
    return bridge.connectionToolContext({ disabledConnections });
  }
  return null;
}

export type PublishApprovalBridgeResult = NotionPagesBridgeResult;

// Desktop: main sends the app secret an approval needs. An Electron shell from
// before this bridge answers `unsupported`, so the dialog asks for an app
// update instead of sending a request the server refuses. The web build has
// no secret to send and gets null: the caller makes the request itself.
export async function publishWithApproval(opts: {
  kind: 'publish' | 'update';
  path: string;
  access?: Record<string, unknown>;
  approvedDatasources: { engine: string; name: string }[];
}): Promise<PublishApprovalBridgeResult | { ok: false; reason: 'unsupported' } | null> {
  if (!isElectron) return null;
  if (typeof bridge.publishWithApproval !== 'function') return { ok: false, reason: 'unsupported' };
  return bridge.publishWithApproval(opts);
}

export interface DrivePickerFile {
  id: string;
  name: string;
  mimeType?: string;
  iconUrl?: string;
  url?: string;
  resourceKey?: string | null;
  /** Project(s) this file was explicitly added to — empty/absent when
   *  only ever picked from connection-details (no project context). */
  projects?: string[];
}

export interface FailedDrivePick {
  id: string;
  name: string;
  reason: string;
}

export interface DrivePickerResult {
  ok: boolean;
  reason?: string;
  /** The connection's full accumulated grant — every file ever picked. */
  files?: DrivePickerFile[];
  /** Only the file(s) the user selected in THIS picker session. */
  newFiles?: DrivePickerFile[];
  failed?: FailedDrivePick[];
}

// Electron-only: opens the Google Picker in the OS default browser (not
// embedded — Google's sign-in step gets blocked inside Electron the same
// way raw OAuth would) and resolves once the user picks files there or
// cancels. Needed because drive.file alone only grants the app access to
// files it created itself — the Picker is how a user grants access to
// existing files without widening the OAuth scope. `fileIds`, when
// known (e.g. from a pasted Drive link), pre-navigates the picker to
// those files for faster consent. `projectName`, when passed, tags any
// newly-picked files as belonging to that project (see DrivePickerFile);
// omit it for connection-details' "Pick files" button, which has no
// project context.
// Web: cancels the in-flight pick (hides its widget and resolves it) — a
// settled call's finish() already no-ops, so calling this is always safe.
let webPickerCancelPrevious: (() => void) | null = null;

const GOOGLE_API_SRC = 'https://apis.google.com/js/api.js';

// How long a picker may sit without reporting anything before it is treated
// as stuck. Deliberately far above any real pick: it can only ever be a
// backstop, never a deadline (see its use below).
const PICKER_STUCK_TIMEOUT_MS = 5 * 60 * 1000;

// Same shape check Electron runs before its own pick
// (drive-picker-service.ts's DRIVE_FILE_ID_RE) — kept in step so one public
// pickDriveFiles() does not validate on one shell and not the other.
const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]+$/;

function validDriveFileIds(fileIds: string[] | undefined): boolean {
  if (fileIds === undefined) return true;
  return Array.isArray(fileIds) && fileIds.every((id) => typeof id === 'string' && DRIVE_FILE_ID_RE.test(id));
}

// Narrow shapes for the parts of Google's Picker SDK this file touches. The
// SDK ships no types of its own and is reached through `window`, so without
// these every call below would be `any` — and this module's one sanctioned
// `any` is the platform-bridge cast at the top of the file.
interface GooglePickerDoc {
  id: string;
  name: string;
  mimeType?: string;
  iconUrl?: string;
  url?: string;
  resourceKey?: string | null;
}
interface GooglePickerCallbackData {
  action: string;
  docs?: GooglePickerDoc[];
}
interface GooglePickerDocsView {
  setFileIds(ids: string[]): GooglePickerDocsView;
  setOwnedByMe(owned: boolean): GooglePickerDocsView;
  setEnableDrives(enabled: boolean): GooglePickerDocsView;
}
interface GooglePickerBuilder {
  setOAuthToken(token: string): GooglePickerBuilder;
  setDeveloperKey(key: string): GooglePickerBuilder;
  setAppId(appId: string): GooglePickerBuilder;
  setTitle(title: string): GooglePickerBuilder;
  enableFeature(feature: unknown): GooglePickerBuilder;
  addView(view: GooglePickerDocsView): GooglePickerBuilder;
  setCallback(cb: (data: GooglePickerCallbackData) => void): GooglePickerBuilder;
  build(): { setVisible(visible: boolean): void };
}
interface GooglePickerApi {
  PickerBuilder: new () => GooglePickerBuilder;
  DocsView: new (viewId: unknown) => GooglePickerDocsView;
  ViewId: { DOCS: unknown };
  Feature: { MULTISELECT_ENABLED: unknown; SUPPORT_DRIVES: unknown };
  Action: { PICKED: string; CANCEL: string; ERROR: string };
}
interface GoogleApiWindow {
  gapi?: { load(module: string, opts: { callback: () => void; onerror?: () => void }): void };
  google?: { picker: GooglePickerApi };
}

function googleApiWindow(): GoogleApiWindow {
  return window as unknown as GoogleApiWindow;
}

// Google's Picker SDK, loaded once into the SPA's own page. Cached per page
// load; a REJECTED load is deliberately NOT cached, so a transient network
// failure can be retried by picking again instead of poisoning the picker for
// the rest of the session.
let googlePickerSdk: Promise<void> | null = null;

function loadGooglePickerSdk(): Promise<void> {
  if (googlePickerSdk) return googlePickerSdk;
  googlePickerSdk = new Promise<void>((resolve, reject) => {
    const unreachable = () => reject(new Error('Could not reach Google to load the file picker.'));
    const loadPickerModule = () => {
      const gapi = googleApiWindow().gapi;
      if (!gapi) { unreachable(); return; }
      // api.js only bootstraps the loader — the picker module itself is a
      // second, separate fetch that can fail on its own.
      gapi.load('picker', {
        callback: () => resolve(),
        onerror: () => reject(new Error('Google Picker could not be loaded.')),
      });
    };
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GOOGLE_API_SRC}"]`);
    if (existing) {
      if (googleApiWindow().gapi) loadPickerModule();
      else {
        existing.addEventListener('load', loadPickerModule, { once: true });
        existing.addEventListener('error', unreachable, { once: true });
      }
      return;
    }
    const script = document.createElement('script');
    script.src = GOOGLE_API_SRC;
    script.async = true;
    script.addEventListener('load', loadPickerModule, { once: true });
    script.addEventListener('error', unreachable, { once: true });
    document.head.appendChild(script);
  }).catch((err) => {
    googlePickerSdk = null;
    throw err;
  });
  return googlePickerSdk;
}

// Persist the grant. The drive.file scope only covers files this app created
// itself, so a connection's `_picked_files` list is the record of what else
// the user explicitly granted — and it is what the agent's own prompt is
// built from (cowork-server's picked_files_by_project). Mirrors Electron's
// savePickedFiles (main/picked-files.ts), including its rule: a failure here
// means NOTHING was persisted, so the caller must not report the pick as
// successful or the UI shows files as granted that the server never recorded.
async function persistPickedFiles(
  engine: string, name: string, files: DrivePickerFile[], projectName?: string,
): Promise<DrivePickerFile[]> {
  const body = files.map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    iconUrl: f.iconUrl,
    url: f.url,
    resourceKey: f.resourceKey ?? null,
    projects: projectName ? [projectName] : [],
  }));
  const merged = await fetchJson<{ files?: DrivePickerFile[] } | null>(
    `/api/v1/connectors/connections/${encodeURIComponent(engine)}/${encodeURIComponent(name)}/picked-files`,
    { method: 'PATCH', body: JSON.stringify({ files: body }) },
  );
  return merged?.files || files;
}

// Web equivalent of the Electron flow above. The Picker renders as an in-page
// overlay in this same, already-authenticated document — it is never a
// top-level navigation to a Google domain — so everything here is a normal
// fetch() carrying the caller's own Bearer header. That removes every failure
// mode the previous popup handoff had: a browser-blocked popup, a click
// activation that expired during an await, and a header-less navigation whose
// token had to be smuggled through an opaque server-side ticket.
async function pickDriveFilesWeb(
  engine: string, name: string, accountEmail: string, fileIds?: string[], projectName?: string,
): Promise<DrivePickerResult> {
  if (!validDriveFileIds(fileIds)) {
    return { ok: false, reason: 'Invalid Google Drive file id.' };
  }
  let creds: { access_token: string; api_key: string; app_id: string; account_email?: string };
  try {
    creds = await fetchJson(`/api/v1/connectors/oauth/${encodeURIComponent(engine)}/picker/token`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  } catch (err) {
    return { ok: false, reason: (err as Error)?.message || 'Could not start the file picker.' };
  }

  try {
    await loadGooglePickerSdk();
  } catch (err) {
    // Deliberately ok:false, where Electron and the replaced picker page both
    // reported a load failure as ok:true with no files. That is not a change
    // of intent — both of those rendered a visible "Could not load Google
    // Picker" card of their own first, so the user still saw the failure and
    // the ok:true only avoided reporting it twice. This flow has no page of
    // its own to show anything on, so ok:true here would mean the user clicks
    // "add files" and silently nothing happens. Returning the reason is what
    // preserves the old behaviour the user actually experienced.
    return { ok: false, reason: (err as Error)?.message || 'Could not load the file picker.' };
  }

  const picker = googleApiWindow().google!.picker;
  const account = creds.account_email || accountEmail;
  const picked = await new Promise<DrivePickerResult>((resolve) => {
    let settled = false;
    const finish = (result: DrivePickerResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(stuckTimer);
      resolve(result);
    };

    // Backstop for the one failure the callback below cannot see. When the
    // widget's iframe renders a static Google 403 (usually an active-account
    // mismatch) there is no picker JS inside it, so PICKED/CANCEL/ERROR never
    // fire and this promise would otherwise never settle. The popup flow this
    // replaces survived that only because the user could close the window;
    // in-page there is nothing to close, so the wait has to be bounded here.
    // There is no Action.LOADED, so a widget the user is simply still
    // browsing is indistinguishable from a stuck one — hence a bound far
    // longer than any real pick rather than a tight one.
    const stuckTimer = setTimeout(() => {
      try { widget?.setVisible(false); } catch { /* already disposed */ }
      finish({
        ok: false,
        reason: `Google Picker did not respond — the browser’s active Google account may not match ${account}.`,
      });
    }, PICKER_STUCK_TIMEOUT_MS);
    // A newer pick supersedes one still on screen — same intent the popup
    // flow had, without the window bookkeeping.
    webPickerCancelPrevious?.();
    webPickerCancelPrevious = () => {
      try { widget?.setVisible(false); } catch { /* already disposed */ }
      finish({ ok: false, reason: 'cancelled' });
    };

    const builder = new picker.PickerBuilder()
      .setOAuthToken(creds.access_token)
      .setDeveloperKey(creds.api_key)
      .setAppId(creds.app_id)
      .setTitle(`Choose files from ${account}`)
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .enableFeature(picker.Feature.SUPPORT_DRIVES)
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED) {
          const files: DrivePickerFile[] = (data.docs || []).map((doc) => ({
            id: doc.id,
            name: doc.name,
            mimeType: doc.mimeType,
            iconUrl: doc.iconUrl,
            url: doc.url,
            resourceKey: doc.resourceKey || null,
          }));
          finish({ ok: true, files, newFiles: files });
        } else if (data.action === picker.Action.CANCEL) {
          // Matches Electron's own /result handler: a Cancel click is a
          // successful pick of nothing, never an error.
          finish({ ok: true, files: [], newFiles: [] });
        } else if (data.action === picker.Action.ERROR) {
          // Without this branch an in-widget error settles nothing and the
          // pick hangs forever. Overwhelmingly this is an active-account
          // mismatch: the widget renders under whichever Google account is
          // ambient in the browser, not the one this token is scoped to, and
          // 403s. Same diagnosis the replaced picker page reported.
          finish({
            ok: false,
            reason: `Google Picker could not open — the browser’s active Google account may not match ${account}.`,
          });
        }
      });

    // Pre-navigate to specific files when the caller already knows them (e.g.
    // a pasted Drive link) — the caller's own value, no server round trip.
    if (fileIds && fileIds.length > 0) {
      builder.addView(new picker.DocsView(picker.ViewId.DOCS).setFileIds(fileIds));
    }
    builder.addView(new picker.DocsView(picker.ViewId.DOCS));
    builder.addView(new picker.DocsView(picker.ViewId.DOCS).setOwnedByMe(false));
    builder.addView(new picker.DocsView(picker.ViewId.DOCS).setEnableDrives(true));

    // The closures above read this only from callbacks that fire after this
    // line, and each wraps the call in a try.
    const widget = builder.build();
    widget.setVisible(true);
  });

  if (!picked.ok || !picked.newFiles?.length) return picked;

  // Persisted BEFORE success is reported — see persistPickedFiles.
  try {
    const merged = await persistPickedFiles(engine, name, picked.newFiles, projectName);
    return { ok: true, files: merged, newFiles: picked.newFiles };
  } catch (err) {
    return { ok: false, reason: (err as Error)?.message || 'Could not save the picked files.' };
  }
}

export async function pickDriveFiles(engine: string, name: string, accountEmail: string, fileIds?: string[], projectName?: string): Promise<DrivePickerResult> {
  if (isElectron && typeof bridge.oauthPickDriveFiles === 'function') {
    return bridge.oauthPickDriveFiles({ engine, name, accountEmail, fileIds, projectName });
  }
  if (isWeb) {
    return pickDriveFilesWeb(engine, name, accountEmail, fileIds, projectName);
  }
  return { ok: false, reason: 'Google Picker is Electron-only for now.' };
}

export async function cancelDrivePicker(): Promise<void> {
  if (isElectron && typeof bridge.oauthCancelPicker === 'function') {
    await bridge.oauthCancelPicker();
  }
  webPickerCancelPrevious?.();
}

export function onOAuthRefreshError(
  cb: (payload: { engine: string; name: string; accountEmail: string; permanent: boolean }) => void,
): () => void {
  if (isElectron && typeof bridge.onOAuthRefreshError === 'function') {
    return bridge.onOAuthRefreshError(cb);
  }
  return () => {};
}

// Tears down any in-flight loopback OAuth listener so the renderer's
// "Cancel login" button can abort the flow without waiting for the
// 5-minute server timeout.
export async function oauthCancel(): Promise<void> {
  if (isElectron && typeof bridge.oauthCancel === 'function') {
    await bridge.oauthCancel();
  }
  // Web: the one login this tab can be waiting on is a custom MCP sign-in.
  if (isWeb) cancelCustomMcpSignIn();
}

// ── MindsHub onboarding bridge ──────────────────────────────────
// See main/app.ts for the rationale on the login/refresh/finalize
// split. Web shells return failure — MindsHub PKCE only runs in
// Electron; the web shell uses Keycloak redirect auth instead.

export interface MindsHubLoginResult {
  ok: boolean;
  reason?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

export async function mindshubLogin(): Promise<MindsHubLoginResult> {
  if (isElectron && typeof bridge.mindshubLogin === 'function') {
    return bridge.mindshubLogin();
  }
  return { ok: false, reason: 'MindsHub login bridge is Electron-only.' };
}

// Sign-up through Keycloak's registration form, same loopback PKCE flow
// as mindshubLogin (ENG-917). The promise stays pending through the
// email-verification pause — resolve may arrive many minutes after call.
export async function mindshubSignup(): Promise<MindsHubLoginResult> {
  if (isElectron && typeof bridge.mindshubSignup === 'function') {
    return bridge.mindshubSignup();
  }
  return { ok: false, reason: 'MindsHub sign-up bridge is Electron-only.' };
}

export async function mindshubRefresh(): Promise<{ ok: boolean; reason?: string; access_token?: string }> {
  if (isElectron && typeof bridge.mindshubRefresh === 'function') {
    return bridge.mindshubRefresh();
  }
  return { ok: false, reason: 'MindsHub refresh bridge is Electron-only.' };
}

/**
 * Commit MindsHub as the provider.
 *
 * `chosenByUser` says a person answered the organization question, as opposed
 * to an id coming from anywhere else; main refuses to move the session off an
 * organization carrying that flag. It is a second argument rather than an
 * inference from `organizationId` on purpose — see selectEntitledOrg (ENG-2199).
 */
export async function mindshubFinalize(
  organizationId?: string,
  chosenByUser?: boolean,
): Promise<{ ok: boolean; reason?: string; upgradeRequired?: boolean; organization?: MindsOrg }> {
  // An explicit pick goes through the method whose presence proves the shell
  // can carry it. Falling back to `mindshubFinalize(id, true)` would look like
  // it worked and silently drop the flag on an older main process.
  if (isElectron && organizationId && chosenByUser && canPickOrganization()) {
    return bridge.mindshubFinalizeChosen!(organizationId);
  }
  if (isElectron && typeof bridge.mindshubFinalize === 'function') {
    return bridge.mindshubFinalize(organizationId, chosenByUser);
  }
  return { ok: false, reason: 'MindsHub finalize bridge is Electron-only.' };
}

/**
 * Whether this shell can be told that a person chose the organization.
 *
 * Renderer bundles update over the air while `src/main/**` only arrives when
 * the shell relaunches into a new build, so a newer renderer runs against an
 * older main process as a matter of course (the supported window for that gap
 * is in docs/update-behavior.md). That shell drops the `chosenByUser` argument, and its
 * entitlement fallback then overrides the pick — the exact defect ENG-2199
 * fixes. Asking the question beats making a promise the shell cannot keep, so
 * the onboarding picker is not offered when this is false.
 */
export function canPickOrganization(): boolean {
  return isElectron && typeof bridge.mindshubFinalizeChosen === 'function';
}

/**
 * Hand a user-supplied MindsHub key to the main process, or clear it with ''.
 *
 * Electron only, and the caller has to know that: main is where the OS keychain
 * and the sidecar hand-over live, so there is nothing on web to route it to.
 * `supported: false` is how a web caller learns to fall back to writing the key
 * as an ordinary setting, which is still what the web deployment does.
 */
export async function mindshubSetUserKey(
  key: string,
): Promise<{ ok: boolean; supported: boolean; reason?: string }> {
  if (isElectron && typeof bridge.mindshubSetUserKey === 'function') {
    const result = await bridge.mindshubSetUserKey(key);
    return { ok: Boolean(result?.ok), supported: true, reason: result?.reason };
  }
  return { ok: false, supported: false };
}

// ---- MindsHub organizations ---------------------------------------------
//
/**
 * Which MindsHub organization this session presents. Electron delegates to the
 * installed main process; web uses the existing Keycloak browser session. An
 * Electron renderer must never fall through to the web implementation because
 * renderer bundles update over the air while `src/main/**` only arrives in a
 * new installer.
 */

export type { MindsOrg } from '../../shared/minds-orgs';

export interface MindsOrgList {
  orgs: MindsOrg[];
  activeOrgId: string | null;
  /** False only when a read did not settle and is worth retrying: a web
   *  network read, or a refused desktop call. */
  reachable?: boolean;
  /** False only when desktop main's read of the person's memberships failed,
   *  so `orgs` holds only the organizations the token names, and a later read
   *  is worth trying. */
  complete?: boolean;
}

type SettledMindsOrgSwitch = {
  activeOrgId: string | null;
  orgs: MindsOrg[];
  reloadRequired?: false;
  clearTenantState?: false;
};

type ReloadingMindsOrgSwitch = {
  activeOrgId: string | null;
  orgs: MindsOrg[];
  /** The tenant may have changed, so the old renderer must not remain usable. */
  reloadRequired: true;
  /** False only for a pre-dispatch adapter-healing reload. */
  clearTenantState: boolean;
};

export type SwitchMindsOrgResult =
  | (SettledMindsOrgSwitch & { ok: true })
  | (SettledMindsOrgSwitch & { ok: false; error: string })
  | (ReloadingMindsOrgSwitch & { ok: true })
  | (ReloadingMindsOrgSwitch & { ok: false; error: string });

const NO_ORGS: MindsOrgList = { orgs: [], activeOrgId: null };

export async function mindshubListOrgs(): Promise<MindsOrgList> {
  if (isElectron) {
    if (typeof bridge.mindshubListOrgs === 'function') {
      try {
        const result = await bridge.mindshubListOrgs();
        return {
          orgs: Array.isArray(result?.orgs) ? result.orgs : [],
          activeOrgId: result?.activeOrgId ?? null,
          ...(result?.complete === false ? { complete: false } : {}),
        };
      } catch (error) {
        /**
         * The resting shape, not a throw. Every caller treats "no organizations"
         * as the state before the read lands, and the one on the onboarding path
         * has no error branch to fall into — a rejection there strands sign-in on
         * the validating screen with nothing on it. It says the read didn't
         * settle, so useMindsOrgs tries again.
         */
        diagnostic("renderer.platform.host", "WARNING", "host_could_not_read_the_mindshub_organizations", '[host] could not read the MindsHub organizations', error);
        return { ...NO_ORGS, reachable: false };
      }
    }
    return NO_ORGS;
  }

  const { listWebOrganizations } = await import('../lib/keycloak');
  const result = await listWebOrganizations();
  if (!result.ok) {
    diagnostic("renderer.platform.host", "WARNING", "host_could_not_read_the_mindshub_organizations", '[host] could not read the MindsHub organizations', result.reason);
    return { ...NO_ORGS, reachable: false };
  }
  return { orgs: result.orgs, activeOrgId: result.activeOrgId, reachable: true };
}

/** The org's images as data: URIs, each null when unset or not loadable. */
export interface DesktopBrandImages {
  iconUrl: string | null;
  logoUrl: string | null;
  logoDarkUrl: string | null;
}

/**
 * Desktop only: hand main the org's image URLs (from org-branding); main
 * downloads them from the auth host, sets the app icon, and returns data:
 * URIs, since this page loads no remote images. null puts the stock app icon
 * back. Web shows the URLs directly and gets null here.
 */
export async function mindshubBrandImages(
  urls: { iconUrl: string | null; logoUrl: string | null; logoDarkUrl: string | null } | null,
): Promise<DesktopBrandImages | null> {
  if (!isElectron || typeof bridge.mindshubBrandImages !== 'function') return null;
  try {
    return (await bridge.mindshubBrandImages(urls)) ?? null;
  } catch {
    return null;
  }
}

/** Desktop only: org id → icon URL in, org id → data: URI out (main downloads them). */
export async function mindshubOrgIconUris(urls: Record<string, string>): Promise<Record<string, string>> {
  if (!isElectron || typeof bridge.mindshubOrgIconUris !== 'function') return {};
  try {
    return (await bridge.mindshubOrgIconUris(urls)) ?? {};
  } catch {
    return {};
  }
}

export type { ArtifactSharePermission };

/**
 * Desktop only: whether the active organization lets this person share an
 * artifact with everyone in it, read by main from auth. Null on web and on a
 * desktop shell older than this call, where the Share dialog stays as it was.
 */
export async function mindshubArtifactSharePermission(): Promise<ArtifactSharePermission | null> {
  if (!isElectron || typeof bridge.mindshubArtifactSharePermission !== 'function') return null;
  try {
    const answer = await bridge.mindshubArtifactSharePermission();
    return {
      sessionCredential: answer?.sessionCredential !== false,
      known: answer?.known === true,
      canShareArtifactsOrg: answer?.canShareArtifactsOrg === true,
    };
  } catch (error) {
    diagnostic("renderer.platform.host", "WARNING", "host_could_not_read_the_artifact_share_permission", '[host] could not read the artifact share permission', error);
    return { sessionCredential: true, known: false, canShareArtifactsOrg: false };
  }
}

export async function mindshubSwitchOrg(organizationId: string): Promise<SwitchMindsOrgResult> {
  if (isElectron) {
    if (typeof bridge.mindshubSwitchOrg === 'function') {
      try {
        return await bridge.mindshubSwitchOrg(organizationId);
      } catch (error) {
        /**
         * A refusal is something the menu renders, so it has to arrive as a
         * value. Throwing past the toast leaves the row looking untouched.
         */
        diagnostic("renderer.platform.host", "WARNING", "host_could_not_change_the_mindshub_organization", '[host] could not change the MindsHub organization', error);
        return { ok: false, activeOrgId: null, orgs: [], error: 'We could not change organization. Please try again.' };
      }
    }
    return { ok: false, activeOrgId: null, orgs: [], error: 'Changing organization needs a newer desktop app.' };
  }

  const { switchWebOrganization } = await import('../lib/keycloak');
  const result = await switchWebOrganization(organizationId);
  if (result.ok) {
    return {
      ok: true,
      activeOrgId: result.activeOrgId,
      orgs: [],
      reloadRequired: result.reloadRequired,
      clearTenantState: result.clearTenantState,
    };
  }
  if (result.reloadRequired) {
    return {
      ok: false,
      activeOrgId: null,
      orgs: [],
      error: result.reason,
      reloadRequired: true,
      clearTenantState: result.clearTenantState,
    };
  }
  return {
    ok: false,
    activeOrgId: null,
    orgs: [],
    error: result.reason,
    reloadRequired: false,
    clearTenantState: false,
  };
}

export async function mindshubGetCachedToken(): Promise<string | null> {
  if (isElectron && typeof bridge.mindshubGetCachedToken === 'function') {
    const result = await bridge.mindshubGetCachedToken();
    return result?.access_token ?? null;
  }
  return null;
}

// Subscribe to MindsHub session-state changes pushed from the main
// process (login, silent refresh, logout, session death). Returns an
// unsubscribe function; no-op in the web shell.
export function onMindsHubAuthChanged(
  cb: (payload: { authenticated: boolean }) => void,
): () => void {
  if (isElectron && typeof bridge.onMindsHubAuthChanged === 'function') {
    return bridge.onMindsHubAuthChanged(cb);
  }
  return () => {};
}

/** Inference credentials have reached the local server, not just the token store. */
export function onMindsHubCredentialChanged(cb: () => void): () => void {
  if (isElectron && typeof bridge.onMindsHubCredentialChanged === 'function') {
    return bridge.onMindsHubCredentialChanged(cb);
  }
  return () => {};
}

/* Whether desktop main names a Factory account for the current store, which
   can differ from the MindsHub sign-in above. Null on the web, on a shell
   that predates the read, and for a value this build doesn't know: the
   window then treats the state as not known. */
export async function getFactoryAccountState(): Promise<FactoryAccountState | null> {
  if (isElectron && typeof bridge.getFactoryAccountState === 'function') {
    const state: unknown = await bridge.getFactoryAccountState();
    return isFactoryAccountState(state) ? state : null;
  }
  return null;
}

/* Calls `cb` with each state main pushes, after every auth transition and
   sidecar state change, and skips a value this build doesn't know. Returns
   the unsubscribe; a no-op on the web and on an older shell. */
export function onFactoryAccountChanged(cb: (state: FactoryAccountState) => void): () => void {
  if (isElectron && typeof bridge.onFactoryAccountChanged === 'function') {
    return bridge.onFactoryAccountChanged((state: unknown) => {
      if (isFactoryAccountState(state)) cb(state);
    });
  }
  return () => {};
}

// Whether the desktop's agent sends its usage events, the shared
// browser's included (COWORK_USAGE_EVENTS in the account's dotenv; on unless
// turned off). Null where the shell can't say: the web, or an older shell.
export async function getUsageEventsPref(): Promise<boolean | null> {
  if (isElectron && typeof bridge.getUsageEventsPref === 'function') {
    return (await bridge.getUsageEventsPref()).enabled;
  }
  return null;
}

export async function setUsageEventsPref(enabled: boolean): Promise<boolean> {
  if (isElectron && typeof bridge.setUsageEventsPref === 'function') {
    return (await bridge.setUsageEventsPref(enabled)).ok;
  }
  return false;
}

export async function getAccessToken(): Promise<string | null> {
  if (isElectron && typeof bridge.getAccessToken === 'function') {
    return bridge.getAccessToken();
  }
  const { getAccessToken: kcGetToken } = await import('../lib/keycloak');
  return kcGetToken();
}

// Signs the user out. On Electron: clears the persisted refresh token and
// strips provider/auth keys from ~/.anton/.env (the main process re-routes the
// UI via webContents.reload()). On web: ends the Keycloak browser session via
// its end-session endpoint, which redirects the tab and — with
// onLoad:'login-required' — forces a fresh login. The keycloak import stays
// behind host.ts so cowork/ never touches the bridge directly (check:cowork-purity).
export async function logout(): Promise<void> {
  if (isElectron && typeof bridge.logout === 'function') {
    await bridge.logout();
    return;
  }
  const { logout: kcLogout } = await import('../lib/keycloak');
  await kcLogout();
}

export interface AccountSession {
  accountId: string | null;
  legacyState: LegacyStateVerdict;
  /** The organization the session is operating as, so the boot purge can drop
   *  the previous one's state before React seeds anything from it. */
  organizationId: string | null;
}

/**
 * The signed-in account and the verdict on unmarked browser state, resolved at
 * preload time and therefore readable synchronously. The async accessors cannot
 * serve the one caller that needs it — the browser-cache purge, which has to run
 * before React mounts.
 *
 * `null` means this shell has no opinion: the web build, and an Electron shell
 * older than the bridge field, which a UI bundle can be hot-swapped onto. That
 * is NOT the same as a shell reporting a signed-out session, and a caller that
 * collapsed the two would stop marking caches on exactly the pairing that has
 * no per-account roots to fall back on.
 */
export function accountSessionSync(): AccountSession | null {
  if (!isElectron) return null;
  const value = (bridge as { accountSession?: unknown }).accountSession;
  if (!value || typeof value !== 'object') return null;
  const { accountId, legacyState, organizationId } = value as Partial<AccountSession>;
  return {
    accountId: typeof accountId === 'string' && accountId ? accountId : null,
    legacyState: legacyState === 'purge' || legacyState === 'undecided' ? legacyState : 'keep',
    organizationId: typeof organizationId === 'string' && organizationId ? organizationId : null,
  };
}

export interface AccountOwnershipQuestion {
  accountId: string;
  accountLabel: string | null;
}

/**
 * Whether the shell needs to ask who owns the data already on this machine, and
 * who it is asking. Desktop-only: on web the server is org-scoped, so there is
 * no shared local store to be ambiguous about. Fail-closed to "no question" — a
 * bridge that cannot answer must not raise a modal nobody can act on.
 */
export async function accountOwnershipPending(): Promise<AccountOwnershipQuestion | null> {
  if (!isElectron || typeof bridge.accountOwnershipPending !== 'function') return null;
  try {
    const result = await bridge.accountOwnershipPending();
    if (!result?.pending || typeof result.accountId !== 'string') return null;
    return {
      accountId: result.accountId,
      accountLabel: typeof result.accountLabel === 'string' ? result.accountLabel : null,
    };
  } catch {
    return null;
  }
}

/**
 * Answer it. The account id goes back so main can refuse an answer meant for a
 * different account than the one now signed in.
 */
export async function decideAccountOwnership(
  accountId: string,
  keepExisting: boolean,
): Promise<{ ok: boolean; reason: string | null }> {
  if (!isElectron || typeof bridge.decideAccountOwnership !== 'function') {
    return { ok: false, reason: 'unsupported' };
  }
  try {
    const result = await bridge.decideAccountOwnership(accountId, keepExisting);
    return {
      ok: Boolean(result?.ok),
      reason: typeof result?.reason === 'string' ? result.reason : null,
    };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

// Re-export a single namespace for ergonomic call sites (`host.openPath(...)`).
export const host = {
  isWeb,
  isElectron,
  isMobileShell,
  mobileShell,
  keepScreenAwake,
  codeModeAvailable,
  homeDir,
  voiceStepMode,
  voiceLoop,
  voiceComputerApi,
  voiceDecider,
  supportsDocumentPreview,
  registersArtifactFrames,
  registerArtifactFrame,
  supportsPreviewListener,
  previewListenerAvailable,
  forgetPreviewListener,
  supportsInAppBrowser,
  supportsComputerControl,
  computerHelperMissing,
  computerOs,
  computerControl,
  inAppBrowser,
  onInAppBrowserRegistered,
  getPlatform,
  isMac,
  getApiOrigin,
  isLocalApiOrigin,
  accountOwnershipPending,
  decideAccountOwnership,
  accountSessionSync,
  getOAuthRedirectUri,
  serverInfo,
  pushesServerState,
  onServerState,
  serverStart,
  serverStop,
  serverDiagnostics,
  canRecoverDataStore,
  dataStoreStartFresh,
  dataStoreUpgrade,
  quitApp,
  openExternal,
  openPendingTab,
  computerCapabilities,
  computerScreenReady,
  computerHostHere,
  runComputerAction,
  computerNav,
  computerSetting,
  widgetWindow,
  onWidgetAsk,
  onWidgetFill,
  onWidgetFold,
  onWidgetProgress,
  voiceRuntimeHere,
  onVoiceRuntime,
  openPath,
  showItemInFolder,
  actOnLibraryAttachment,
  flushLibraryDrafts,
  supportsLibraryAttachmentActions,
  pickCodeFolder,
  detectClaudeCode,
  startCodingTerminal,
  getCodingTerminalMode,
  sendCodingTerminalInput,
  resizeCodingTerminal,
  isCodingTerminalRunning,
  killCodingTerminal,
  inspectCodingTask,
  removeCodingTask,
  onCodingTerminalData,
  onCodingTerminalExit,
  onWindowVisibility,
  getPathForFile,
  getUIVersion,
  getVersionInfo,
  readSettings,
  saveSettings,
  restartServer,
  factoryStart,
  factoryHealth,
  factoryRecords,
  factoryNotifications,
  factoryWorkspace,
  factoryLaunch,
  factoryTray,
  factorySendQueue,
  factoryChatDrafts,
  userTerminal,
  checkInstall,
  checkConfigured,
  awaitBootReady,
  skipLaunchUpdate,
  validateProvider,
  startInstall,
  cancelInstall,
  onInstallProgress,
  onInstallLog,
  onInstallDone,
  onInstallError,
  onInstallCancelled,
  onUpdateStatus,
  applyUpdate,
  drainUpdateJournal,
  ackUpdateJournal,
  setScheduleKeepAwake,
  watchUpdateState,
  applyUpdates,
  checkForUpdates,
  getShellUpdate,
  getShellSupport,
  getShellAutoUpdate,
  onShellAutoUpdate,
  checkShellAutoUpdate,
  downloadShellAutoUpdate,
  installShellAutoUpdate,
  oauthConnect,
  oauthCancel,
  mindshubLogin,
  mindshubSignup,
  mindshubRefresh,
  mindshubFinalize,
  canPickOrganization,
  mindshubSetUserKey,
  mindshubListOrgs,
  mindshubArtifactSharePermission,
  mindshubSwitchOrg,
  mindshubGetCachedToken,
  onMindsHubAuthChanged,
  getFactoryAccountState,
  onFactoryAccountChanged,
  getUsageEventsPref,
  setUsageEventsPref,
  getAccessToken,
  logout,
  keychainRevoke,
  setConnectionAccessMode,
  customMcpAvailable,
  customMcpConnect,
  customMcpSummary,
  customMcpTools,
  customMcpSetTools,
  customMcpReconnect,
  customMcpDisconnect,
  customMcpRedirectUri,
  customMcpFinish,
  notionSearchPages,
  connectionToolContext,
  notionFetchPage,
  publishWithApproval,
  onOAuthRefreshError,
  pickDriveFiles,
  cancelDrivePicker,
};

export default host;
