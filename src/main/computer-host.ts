/*
 * "Talk to your Mac" (ENG-5748) and "Talk to your PC" (ENG-5822): the
 * lifecycle of the helper, the bridge, the floating widget and the menu-bar
 * (or tray) item, and the registration with the local server. The same on
 * both: what differs by OS comes from ComputerPlatform (computer-platform.ts).
 *
 * - The feature runs only where a helper binary ships, and only while the person's `computer_control_enabled` setting is on. Main
 *   reads the setting from the server's GET /api/v1/computer/status, as the
 *   in-app browser's own status comes from the server: after every server
 *   start and whenever Settings saves the switch (computer:refresh). A
 *   server without that route (an older one) leaves the feature off, and so
 *   does a status that says zero data retention or an unsupported provider.
 * - On: the helper starts, the bridge listens on 127.0.0.1 with a fresh
 *   32-byte key, the widget and the menu-bar item show, and main registers
 *   {url, key, version, platform, permissions} with PUT
 *   /api/v1/runtime-credential/computer and its own headers (authHeader:
 *   the bearer and the window proof, like the browser's registration). It
 *   registers again after every server start and when a permission changes.
 * - Off: DELETE the registration, then tear everything down.
 *
 * Hold-to-talk comes from the helper (a Carbon hotkey, else its input tap),
 * which reports key down and key up. When the helper can do neither, the
 * shortcut falls back to Electron's globalShortcut as a toggle.
 *
 * IPC from Settings answers only the main window's main frame; IPC from the
 * widget answers only the widget's main frame.
 */

import type { DockItem, DockOp } from '../shared/widget-dock';
import { AIM_REST_MS, aimFlightMs, type AimOf } from '../shared/voice-aim';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import type { BrowserWindow, IpcMain, IpcMainEvent, IpcMainInvokeEvent, Menu, MenuItemConstructorOptions } from 'electron';
import type { ChildProcess } from 'child_process';
import { diagnostic } from '../shared/diagnostics';
import { IPC } from '../shared/ipc-channels';
import {
  COMPUTER_BRIDGE_VERSION,
  COMPUTER_REGISTRATION_PATH,
  COMPUTER_STATUS_PATH,
  ConfirmClock,
  type ComputerPermissions,
  type ComputerStatus,
  type ConfirmReason,
  DEFAULT_TALK_SHORTCUT,
  type DisplayInfo,
  type HelperStatus,
  isTalkShortcut,
  parseCallAction,
  parseCallState,
  parsePillRect,
  talkInput,
  type PrivacyPane,
  type TalkEdge,
  type MainCallAction,
  type ComputerOs,
  TALK_SHORTCUT_CHOICES,
} from '../shared/computer-contract';
import { computerPlatform, type ComputerPlatform } from './computer-platform';
import { type ComputerBridge, type OverlayCommand, startComputerBridge } from './computer-bridge';
import { ComputerHelper, type HelperEvent } from './computer-helper';
import type { ComputerAccess } from './computer-nav';
import { RuntimeCredentialRegistration, type RegistrationDeps } from './browser-register';
import type { ComputerWidgetWindow } from './computer-widget-window';
import { type ComputerTray, orbMenuTemplate, parseTrayLabels } from './computer-tray';
import { type RunningTurn, runComputerTurn } from './computer-turn';

const PERMISSION_POLL_MS = 5000;
const STATUS_TIMEOUT_MS = 10_000;
/* Answers that reach the pill this soon after our own input ends could be our own clicks. */
const OWN_INPUT_GRACE_MS = 300;
/* A turn with no activity (submit, act, overlay, confirm) for this long is over, whatever the widget said. */
export const TURN_IDLE_MS = 5 * 60_000;

/** Server reasons that keep the feature off even with the switch on. */
const OFF_REASONS = new Set([
  'disabled', 'zdr_restricted', 'agent_unsupported', 'org_disabled', 'not_desktop',
  // The server's (ENG-5822): a platform it doesn't know; a Windows bridge with an agent too old for it.
  'unsupported_platform', 'agent_unsupported_platform',
]);

/** Reasons that leave the feature on: none, or the desktop simply not registered yet. */
const ON_REASONS = new Set([null, 'not_registered']);

/** Whether GET /api/v1/computer/status says the feature is on, and why not when it is off.
    A reason this build doesn't know keeps it off: it fails closed. */
export function readComputerSwitch(body: unknown): { on: boolean; reason: string | null } {
  if (typeof body !== 'object' || body === null) return { on: false, reason: 'unreadable' };
  const b = body as Record<string, unknown>;
  const reason = typeof b.reason === 'string' ? b.reason : null;
  if (b.enabled !== true) return { on: false, reason: reason ?? 'disabled' };
  if (reason && OFF_REASONS.has(reason)) return { on: false, reason };
  if (!ON_REASONS.has(reason)) return { on: false, reason };
  return { on: true, reason };
}

/** "ctrl+alt+space" as an Electron accelerator: "Control+Alt+Space". */
export function toAccelerator(shortcut: string): string {
  const names: Record<string, string> = { ctrl: 'Control', alt: 'Alt', cmd: 'Command', shift: 'Shift', space: 'Space' };
  return shortcut.split('+').map((k) => names[k] ?? k.toUpperCase()).join('+');
}

export function newComputerKey(): string {
  return randomBytes(32).toString('base64url');
}

export interface ComputerRegistrationBody {
  url: string;
  key: string;
  version: number;
  /** The helper's OS: the server words and keys its prompts for it. */
  platform: ComputerOs;
  /** The helper's permissions, and `voice_anton` once this desktop answers Anton's desktop tool (/voice/anton):
      cowork-server (#1485) gives Anton its `desktop` tool only then. Released servers take any boolean here. */
  permissions: ComputerPermissions & { voice_anton?: true };
}

/** What the helper's `--probe` says. */
export interface HelperProbe { screen: boolean; accessibility: boolean; stopControls: boolean }

/** Reads `--probe`'s one JSON line; null when it isn't one. */
export function readHelperProbe(stdout: string): HelperProbe | null {
  try {
    const p = JSON.parse(String(stdout).trim().split('\n').pop() || '') as Record<string, unknown>;
    if (typeof p.screen !== 'boolean' || typeof p.accessibility !== 'boolean') return null;
    return { screen: p.screen, accessibility: p.accessibility, stopControls: p.stop_controls === true };
  } catch {
    return null;
  }
}

export interface ComputerHostDeps extends RegistrationDeps {
  platform: NodeJS.Platform;
  /** This OS's pieces (computer-platform.ts). Missing: computerPlatform(platform) without services. */
  computerPlatform?: ComputerPlatform | null;
  helperBinary(): string | null;
  spawn(file: string, args: string[]): ChildProcess;
  ownerPids(): number[];
  microphoneGranted(): boolean;
  /** What macOS says of this app's own Screen Recording and Accessibility, read in main. Not
      always the helper's answer (a run from the repository: Electron and the helper binary are
      two apps to macOS), so it stands in only until the helper's probe answers. */
  screenGranted?(): boolean;
  accessibilityGranted?(): boolean;
  /** The helper binary's own permissions, read without starting it (`--probe`): the same reading
      the running helper reports after Save. Null when it can't be read. */
  probeHelper?(): Promise<HelperProbe | null>;
  /** Dev only: a line of what Settings was shown and from which reading (no titles, nothing said). */
  recordStatus?(line: string): void;
  askMicrophone(): Promise<boolean>;
  openExternal(url: string): Promise<void> | void;
  /** Where the desktop's own settings for the feature live (the talk shortcut). */
  settingsFile(): string;
  widget: ComputerWidgetWindow;
  tray: ComputerTray;
  mainWindow(): BrowserWindow | null;
  /** Electron's globalShortcut, for the toggle fallback. */
  registerShortcut(accelerator: string, run: () => void): boolean;
  unregisterShortcut(accelerator: string): void;
  /** Brings the main window up on Settings > Computer control. */
  showSettings(): void;
  buildMenu(template: MenuItemConstructorOptions[]): Menu;
}

/** Where the Settings switch saves: the same bulk settings write (api.js updateSettings). */
export const SETTINGS_PATH = '/api/v1/settings/';

interface PendingConfirm {
  id: string;
  clock: ConfirmClock;
  done(reason: ConfirmReason): void;
}

export class ComputerHost {
  private enabled = false;
  /** The person hid the widget (its menu, the tray); the talk key or the tray brings it back. */
  private widgetHidden = false;
  private serverReason: string | null = null;
  private key = newComputerKey();
  private bridge: ComputerBridge | null = null;
  private readonly helper: ComputerHelper;
  private readonly registration: RuntimeCredentialRegistration<ComputerRegistrationBody>;
  private registered = false;
  private permissionsSeen: ComputerPermissions = { screen: false, accessibility: false, microphone: false };
  private displaysSeen: DisplayInfo[] = [];
  private talkVia: ComputerStatus['talk'] = 'none';
  private stopControls = false;
  /* The helper's probe, until the running helper reports: null before the first. */
  private probed: HelperProbe | null = null;
  private widgetFocused = false;
  /* The page wants the keyboard (its field or pill is open), and the window really has it. */
  private widgetWantsFocus = false;
  private widgetWindowFocused = false;
  private turnIdle: NodeJS.Timeout | null = null;
  /* A widget turn runs (from its submit to its end), whether or not the idle clock counts it busy. */
  private turnOpen = false;
  /* The widget's typed request, run here. */
  private turn: RunningTurn | null = null;
  /* The app's voice call is up; work it handed Anton is running. */
  private callLive = false;
  private callWorking = false;
  // Voice work pending with or without a call (the app's window says): Esc twice stops it.
  private voicePending = false;
  // What the helper was last told (set_busy): sent again only when it changes.
  private helperArm: { busy: boolean; armed: boolean } | null = null;
  /* The org's icon (a data: URI) for the orb and the menu-bar item; null is the stock bear. */
  private brandIcon: string | null = null;
  private shortcut: string = DEFAULT_TALK_SHORTCUT;
  private fallbackAccelerator: string | null = null;
  private talking = false;
  private acting = false;
  private actingEndedAt = 0;
  private turnBusy = false;
  private confirm: PendingConfirm | null = null;
  private poll: NodeJS.Timeout | null = null;
  private sync: Promise<void> = Promise.resolve();

  private readonly os: ComputerPlatform | null;

  constructor(private readonly deps: ComputerHostDeps) {
    this.os = deps.computerPlatform !== undefined ? deps.computerPlatform : computerPlatform(deps.platform);
    this.shortcut = this.readShortcut();
    this.helper = new ComputerHelper({
      binaryPath: () => deps.helperBinary(),
      spawn: (file, args) => deps.spawn(file, args),
      ownerPids: () => deps.ownerPids(),
      shortcut: () => this.shortcut,
      onEvent: (event) => this.onHelperEvent(event),
      onStatus: () => this.pushStatus(),
    });
    this.registration = new RuntimeCredentialRegistration<ComputerRegistrationBody>(deps, {
      path: COMPUTER_REGISTRATION_PATH,
      label: 'computer',
      request: (body) => (body ? { method: 'PUT', body } : { method: 'DELETE' }),
    });
  }

  /** A helper ships for this OS: what the preload's supportsComputerControl says. */
  supported(): boolean {
    return this.os !== null && this.deps.helperBinary() !== null;
  }

  private defaultShortcut(): string {
    return this.os?.defaultTalkShortcut ?? DEFAULT_TALK_SHORTCUT;
  }

  private shortcutChoices(): readonly string[] {
    return this.os?.talkShortcutChoices ?? TALK_SHORTCUT_CHOICES;
  }

  currentKey(): string {
    return this.key;
  }

  bridgeUrl(): string | null {
    return this.bridge?.url ?? null;
  }

  /** The voice call's steps (computer-nav.ts): the bridge's calls in process,
      while the switch is on and the helper runs; null otherwise. */
  /** The running helper's requests, for the OS's own reads (a browser's tab strip on Windows); null while it doesn't run. */
  helperRequest(): ((method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>) | null {
    if (!this.enabled || this.helper.state !== 'ready') return null;
    return (method, params, timeoutMs) => this.helper.request(method, params, timeoutMs);
  }

  voiceAccess(): ComputerAccess | null {
    const bridge = this.bridge;
    if (!this.enabled || !bridge || this.helper.state !== 'ready') return null;
    return {
      ops: bridge.ops,
      permissions: () => ({ accessibility: this.permissionsSeen.accessibility, screen: this.permissionsSeen.screen }),
      dismissConfirm: () => this.answerConfirm('cancel'),
    };
  }

  /** Opens a System Settings privacy pane. */
  async openPrivacy(pane: PrivacyPane): Promise<void> {
    const url = this.os?.privacyPaneUrl(pane) ?? null;
    if (!url) throw new Error('bad pane');
    await this.deps.openExternal(url);
  }

  // ---- The switch -----------------------------------------------------------

  /** The started hook's step: after every server start. */
  serverStarted(): Promise<void> {
    this.registered = false;
    return this.refresh();
  }

  /** Reads the server's switch again and follows it. Runs one at a time. */
  refresh(): Promise<void> {
    const next = this.sync.then(() => this.follow()).catch((error) => diagnostic('main.computer-host', 'WARNING', 'computer_host_refresh_failed', error));
    this.sync = next;
    return next;
  }

  private async readSwitch(): Promise<{ on: boolean; reason: string | null }> {
    const port = this.deps.serverPort();
    if (!port) return { on: this.enabled, reason: this.serverReason };
    try {
      const res = await this.deps.fetch(`http://127.0.0.1:${port}${COMPUTER_STATUS_PATH}`, {
        headers: this.deps.authHeader(),
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (res.status === 404) return { on: false, reason: 'not_supported_by_server' };
      if (!res.ok) return { on: false, reason: 'unreadable' };
      return readComputerSwitch(await res.json());
    } catch {
      return { on: false, reason: 'unreadable' };
    }
  }

  private async follow(): Promise<void> {
    if (!this.supported()) return;
    const { on, reason } = await this.readSwitch();
    this.serverReason = reason;
    if (on && !this.enabled) await this.turnOn();
    else if (!on && this.enabled) await this.turnOff();
    else if (on) await this.register();
    // "not_registered" was read before this registration: the server's answer now, not that one.
    if (on && this.registered && this.serverReason === 'not_registered') this.serverReason = (await this.readSwitch()).reason;
    this.pushStatus();
  }

  private async turnOn(): Promise<void> {
    this.enabled = true;
    this.key = newComputerKey();
    this.helper.start();
    this.bridge = await startComputerBridge({
      token: () => this.key,
      helperRequest: (method, params, timeoutMs) => this.helper.request(method, params, timeoutMs),
      helperStatus: () => this.helper.state,
      permissions: async () => this.permissions(),
      displays: async () => this.displaysSeen,
      busy: () => this.acting || this.turnBusy,
      stopControls: () => this.stopControls,
      confirm: (request, target) => this.askConfirm(request.id, request.summary, request.detail, request.countdown_s, target),
      overlay: (command) => this.overlay(command),
      // The widget measures in Electron's DIPs; the helper in its own space (the same on a Mac).
      forbiddenRects: () => this.deps.widget.forbiddenRects().map((r) => {
        const h = this.toHelperRect({ x: r[0], y: r[1], width: r[2], height: r[3] });
        return [h.x, h.y, h.width, h.height];
      }),
      keys: this.os ? { map: (keys) => this.os!.mapKeys(keys), refuses: (keys) => this.os!.refusesChord(keys) } : undefined,
      stopped: () => this.deps.widget.sendEvent({ kind: 'stop' }),
      acting: (busy) => this.setActing(busy),
      voiceAnton: (body) => (this.voiceAnton ? this.voiceAnton(body) : Promise.resolve({ ok: false, id: '', op: '', error: { code: 'no_desktop', message: "The desktop's voice isn't ready." } })),
    });
    this.deps.widget.show();
    this.widgetHidden = false;
    this.deps.widget.setSticky({ kind: 'brand', icon: this.brandIcon });
    this.deps.tray.setBrand(this.brandIcon);
    this.deps.tray.show();
    this.deps.tray.setWidgetShown(true);
    this.poll = setInterval(() => void this.pollHelper(), PERMISSION_POLL_MS);
    this.poll.unref?.();
    await this.register();
  }

  private async turnOff(): Promise<void> {
    this.enabled = false;
    this.probed = null;
    this.cancelTurn();
    this.controlCall('end');
    this.endTurn();
    this.widgetWantsFocus = false;
    this.widgetWindowFocused = false;
    this.setWidgetFocus(false);
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.answerConfirm('no_widget');
    this.dropFallbackShortcut();
    // Nothing can act from here on: the helper and the bridge go first, then the server forgets the key.
    this.helper.stop();
    await this.bridge?.close();
    this.bridge = null;
    await this.registration.push(null);
    this.registered = false;
    this.deps.widget.close();
    this.deps.tray.destroy();
    this.talking = false;
  }

  /** At quit: the registration is cleared and the helper stops. */
  async stop(): Promise<void> {
    if (this.enabled) await this.turnOff();
  }

  private permissions(): ComputerPermissions {
    return { ...this.permissionsSeen, microphone: this.deps.microphoneGranted() };
  }

  /* Whether the running helper has reported its permissions; until then, main's own reading stands in. */
  private helperReports(): boolean {
    return this.enabled && this.helper.state === 'ready';
  }

  /** The permissions Settings shows: the helper's once it runs, else main's own reading, so
      granted permissions show as granted the moment the switch is on, before Save. */
  private shownPermissions(): ComputerPermissions {
    if (this.helperReports()) return this.permissions();
    if (this.probed) return { screen: this.probed.screen, accessibility: this.probed.accessibility, microphone: this.deps.microphoneGranted() };
    return {
      screen: this.deps.screenGranted?.() ?? this.permissionsSeen.screen,
      accessibility: this.deps.accessibilityGranted?.() ?? this.permissionsSeen.accessibility,
      microphone: this.deps.microphoneGranted(),
    };
  }

  /** The stop controls Settings shows: the helper's tap once it runs; before, whether it could
      run (the tap needs Accessibility, or Input Monitoring which only the helper can read). */
  private shownStopControls(): boolean {
    if (this.helperReports()) return this.stopControls;
    if (this.probed) return this.probed.stopControls;
    return this.shownPermissions().accessibility;
  }

  /** Where the permissions Settings shows come from. */
  private shownFrom(): 'helper' | 'probe' | 'main' {
    if (this.helperReports()) return 'helper';
    return this.probed ? 'probe' : 'main';
  }

  /** Settings' re-check, the same reading Save leads to: the running helper is asked; before it
      runs, the helper binary is probed (macOS answers for it, not for Electron). */
  async recheck(): Promise<ComputerStatus> {
    if (this.helperReports()) await this.pollHelper();
    else await this.probe();
    const status = this.status();
    this.recordShown(status);
    return status;
  }

  /* One probe at a time: reads while one runs wait for it, never start another. */
  private probing: Promise<void> | null = null;

  private probe(): Promise<void> {
    if (!this.probing) this.probing = this.probeOnce().finally(() => { this.probing = null; });
    return this.probing;
  }

  private async probeOnce(): Promise<void> {
    if (!this.supported() || !this.deps.probeHelper) return;
    const probed = await this.deps.probeHelper().catch(() => null);
    if (!probed || this.helperReports()) return;
    const changed = JSON.stringify(probed) !== JSON.stringify(this.probed);
    this.probed = probed;
    if (changed) this.pushStatus();
  }

  private recordShown(status: ComputerStatus): void {
    if (!this.deps.recordStatus) return;
    this.deps.recordStatus(JSON.stringify({
      at: new Date().toISOString(), from: this.shownFrom(), enabled: status.enabled, helper: status.helper,
      shown: { ...status.permissions, stopControls: status.stopControls },
      main: { screen: this.deps.screenGranted?.() ?? null, accessibility: this.deps.accessibilityGranted?.() ?? null },
      probe: this.probed,
    }));
  }

  private async register(): Promise<void> {
    if (!this.enabled || !this.bridge) return;
    const body: ComputerRegistrationBody = {
      url: this.bridge.url,
      key: this.key,
      version: COMPUTER_BRIDGE_VERSION,
      platform: this.os?.os ?? 'darwin',
      permissions: { ...this.permissions(), ...(this.voiceAnton ? { voice_anton: true as const } : {}) },
    };
    this.registered = await this.registration.push(body);
  }

  private async pollHelper(): Promise<void> {
    if (!this.enabled || this.helper.state !== 'ready') return;
    try {
      this.absorbStatus(await this.helper.request('status', {}, 5000));
    } catch { /* the next poll tries again */ }
  }

  /** Takes the helper's permissions, displays and talk route; re-registers when a permission changed. */
  private absorbStatus(status: Record<string, unknown>): void {
    const p = (status.permissions ?? {}) as Record<string, unknown>;
    const before = this.permissions();
    this.permissionsSeen = { screen: p.screen === true, accessibility: p.accessibility === true, microphone: false };
    if (Array.isArray(status.displays)) this.displaysSeen = status.displays as DisplayInfo[];
    if (status.talk === 'hotkey' || status.talk === 'tap' || status.talk === 'none') this.talkVia = status.talk;
    if (typeof status.stop_controls === 'boolean') this.stopControls = status.stop_controls;
    this.syncFallbackShortcut();
    const after = this.permissions();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      void this.register().then(() => this.pushStatus());
    }
    this.pushStatus();
  }

  // ---- Status for Settings ---------------------------------------------------

  status(): ComputerStatus {
    const supported = this.supported();
    let helper: ComputerStatus['helper'] = 'off';
    if (!supported) helper = 'missing';
    else if (this.enabled) helper = this.helper.state;
    return {
      supported,
      enabled: this.enabled,
      helper,
      permissions: this.shownPermissions(),
      shortcut: this.shortcut,
      talk: this.enabled ? this.talkVia : 'none',
      registered: this.registered,
      reason: this.serverReason,
      stopControls: this.shownStopControls(),
      widgetShown: this.enabled && !this.widgetHidden,
      os: this.os?.os ?? 'darwin',
      asks: [...(this.os?.asks ?? ['screen', 'accessibility', 'microphone'])],
      shortcutChoices: [...this.shortcutChoices()],
    };
  }

  private toHelperRect(rect: { x: number; y: number; width: number; height: number }) {
    return this.os ? this.os.toHelperRect(rect) : rect;
  }

  /** A point the helper gave (a frame's target), in Electron's DIPs, where the widget draws. */
  private fromHelper(gx: number, gy: number): { gx: number; gy: number } {
    const p = this.os ? this.os.fromHelperPoint({ x: gx, y: gy }) : { x: gx, y: gy };
    return { gx: p.x, gy: p.y };
  }

  private pushStatus(): void {
    const win = this.deps.mainWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(IPC.COMPUTER_STATUS, this.status());
  }

  // ---- The shortcut -----------------------------------------------------------

  /* The desktop's own settings for the feature: the talk shortcut, and the
     conversation the widget's typed requests go to. */
  private readSaved(): { talkShortcut?: unknown; conversationId?: unknown } {
    try {
      const saved: unknown = JSON.parse(fs.readFileSync(this.deps.settingsFile(), 'utf-8'));
      return saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
    } catch {
      return {};
    }
  }

  private writeSaved(change: Record<string, unknown>): void {
    try {
      fs.writeFileSync(this.deps.settingsFile(), `${JSON.stringify({ ...this.readSaved(), ...change })}\n`, { mode: 0o600 });
    } catch (error) {
      diagnostic('main.computer-host', 'WARNING', 'computer_host_could_not_save_its_settings', error);
    }
  }

  private readShortcut(): string {
    const saved = this.readSaved().talkShortcut;
    return isTalkShortcut(saved, this.os?.os) ? saved : this.defaultShortcut();
  }

  async setShortcut(value: unknown): Promise<ComputerStatus> {
    if (!isTalkShortcut(value, this.os?.os)) throw new Error('bad shortcut');
    this.shortcut = value;
    this.writeSaved({ talkShortcut: value });
    if (this.enabled && this.helper.state === 'ready') {
      try {
        const answer = await this.helper.request('set_shortcut', { shortcut: value }, 5000);
        if (answer.via === 'hotkey' || answer.via === 'tap' || answer.via === 'none') this.talkVia = answer.via;
      } catch { /* the helper's next start reads the shortcut from its arguments */ }
      this.dropFallbackShortcut();
      this.syncFallbackShortcut();
    }
    this.pushStatus();
    return this.status();
  }

  /* With no talk route in the helper, the shortcut toggles listening through globalShortcut. */
  private syncFallbackShortcut(): void {
    if (!this.enabled || this.talkVia !== 'none') {
      this.dropFallbackShortcut();
      return;
    }
    const accelerator = toAccelerator(this.shortcut);
    if (this.fallbackAccelerator === accelerator) return;
    this.dropFallbackShortcut();
    if (this.deps.registerShortcut(accelerator, () => this.toggleTalk())) this.fallbackAccelerator = accelerator;
  }

  private dropFallbackShortcut(): void {
    if (this.fallbackAccelerator) this.deps.unregisterShortcut(this.fallbackAccelerator);
    this.fallbackAccelerator = null;
  }

  /* The talk key's edges: a tap starts or ends the call (talkInput). Main
     hands the action to the app's window at once, on the key's down edge,
     so the call starts connecting before any widget state updates; the
     widget gets the edge too, to show it connecting. Whether the call
     listens (`talking`, the tray) follows the call the app's window
     reports, not the key. */
  private keyDown = false;
  // A call was asked for and the app's window hasn't reported it yet.
  private callAsked = false;
  /* The widget's word that voice is available: the talk key starts a call only then. */
  private voiceOk = false;
  /** Anton's desktop tool (voice-anton.ts), set once main's voice pieces exist; the bridge's /voice/anton. */
  private voiceAnton: ((body: unknown) => Promise<unknown>) | null = null;
  /** Requests handed to the main window's voice call, by id, until it answers or their time runs out. */
  private antonPending = new Map<string, (reply: unknown) => void>();

  private talk(edge: TalkEdge): void {
    this.keyDown = edge === 'down';
    // Only with voice available (the widget's word): without it the key opens the typed field.
    const { action } = this.voiceOk ? talkInput({ inCall: this.callLive || this.callAsked }, edge) : { action: null };
    if (action) {
      const starting = action === 'hands_free';
      // A hidden window runs the call: not throttled from the first moment.
      if (starting) this.unthrottle();
      // Asked only once the app's window has it: with no window, nothing is pending.
      this.callAsked = this.controlCall(action) && starting;
    }
    // The talk key brings a hidden widget back.
    this.showWidget();
    this.deps.widget.sendTalk(edge);
  }

  /** The fallback shortcut and the tray's Listen: one tap. */
  toggleTalk(): void {
    this.talk('down');
    this.talk('up');
  }

  // ---- Helper events -------------------------------------------------------------

  private onHelperEvent(event: HelperEvent): void {
    switch (event.event) {
      case 'ready':
        this.absorbStatus(event);
        // A restarted helper starts idle and unfocused: tell it where things stand.
        // A restarted helper starts idle: told only what differs.
        this.helperArm = { busy: false, armed: false };
        this.syncHelperArm();
        if (this.widgetFocused) void this.helper.request('set_widget_focus', { focused: true }, 2000).catch(() => undefined);
        void this.helper.request('set_shortcut', { shortcut: this.shortcut }, 5000)
          .then((answer) => { if (answer.via === 'hotkey' || answer.via === 'tap' || answer.via === 'none') this.talkVia = answer.via; this.syncFallbackShortcut(); this.pushStatus(); })
          .catch(() => undefined);
        break;
      case 'talk_down':
        if (!this.keyDown) this.talk('down');
        break;
      case 'talk_up':
        if (this.keyDown) this.talk('up');
        break;
      case 'escape_key':
        // Maybe the first of a pair: the call's log has it (only while Esc twice would stop something).
        if (this.armed()) this.controlCall('stop_key');
        if (this.confirm) this.answerConfirm('escape');
        break;
      case 'stopped':
        if (event.reason === 'escape') {
          // Esc twice stops everything: the confirm, the typed request, and everything voice runs (the plan, the
          // step, Anton's desktop do, a widget voice is changing), and the call ends.
          this.answerConfirm('escape');
          this.cancelTurn();
          if (!this.controlCall('stop_all')) this.controlCall('end');
          this.deps.widget.sendEvent({ kind: 'stop' });
        } else {
          // A takeover or a /stop: the call's computer task ends, as with Esc twice; the call goes on.
          this.controlCall('stop_task');
          this.deps.widget.sendEvent({ kind: 'state', state: 'stopped', label: '' });
        }
        break;
      default:
        break;
    }
  }

  // ---- The widget -------------------------------------------------------------------

  /* The action orb (voice-aim.ts): out of the widget orb to each voice step's target, the step running as it
     lands; home again after the last. Where it last went, in widget pixels, and when the steps ended: a step
     soon after flies on from there. Never when the person hid the widget. */
  private aimAt: { x: number; y: number } | null = null;
  private aimEndedAt = 0;

  async aim(aim: AimOf & { label: string }, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => { setTimeout(r, ms); })): Promise<void> {
    const widget = this.deps.widget;
    if (!widget.open || !widget.visible) return;
    const local = (p: { x: number; y: number }) => { const g = this.fromHelper(p.x, p.y); return widget.toLocal(g.gx, g.gy); };
    if (!aim.point) {
      if (this.aimAt) widget.sendEvent({ kind: 'aim', stage: aim.stage, label: aim.label, ms: 0 });
      return;
    }
    const at = local(aim.point);
    if (!at) return;
    const out = this.aimAt && (this.aimEndedAt === 0 || Date.now() - this.aimEndedAt < AIM_REST_MS) ? this.aimAt : null;
    const ms = aimFlightMs(out, at);
    const from = aim.from ? local(aim.from) : null;
    this.aimAt = at;
    this.aimEndedAt = 0;
    widget.sendEvent({ kind: 'aim', stage: aim.stage, label: aim.label, ms, x: at.x, y: at.y, ...(aim.dir ? { dir: aim.dir } : {}), ...(from ? { from } : {}) });
    if (ms > 0) await wait(ms);
  }

  /** The steps ended: how, shown where the orb is; it goes home on its own after AIM_REST_MS. A stop hides it at once. */
  aimEnd(how: 'done' | 'stuck' | 'stopped' | 'ask'): void {
    if (!this.aimAt && how !== 'stopped') return;
    this.deps.widget.sendEvent({ kind: 'aim_end', how });
    this.aimEndedAt = Date.now();
    if (how === 'stopped') this.aimAt = null;
  }

  /** A stage shown where the orb is while it's out; 'think' with the orb home shows it beside the bear orb (the step
      picker, Jev, a consult or a compose working); 'clear' ends that. Never while the person hid the widget. */
  private aimThinking = false;
  aimStage(stage: 'think' | 'ask' | 'look' | 'clear'): void {
    const widget = this.deps.widget;
    if (!widget.open || !widget.visible) return;
    const out = Boolean(this.aimAt) && (this.aimEndedAt === 0 || Date.now() - this.aimEndedAt < AIM_REST_MS);
    if (stage === 'clear') {
      if (this.aimThinking) widget.sendEvent({ kind: 'aim', stage: 'clear', label: '', ms: 0 });
      this.aimThinking = false;
      return;
    }
    if (stage === 'think') this.aimThinking = true;
    if (out || stage === 'think') widget.sendEvent({ kind: 'aim', stage, label: '', ms: 0 });
  }

  private setActing(busy: boolean): void {
    this.touchTurn();
    this.acting = busy;
    if (!busy) this.actingEndedAt = Date.now();
    this.deps.tray.setBusy(busy || this.turnBusy);
    this.syncHelperArm();
  }

  private overlay(command: OverlayCommand): void {
    this.touchTurn();
    const widget = this.deps.widget;
    // A widget the person hid stays hidden; the talk key or the tray brings it back.
    if (!widget.open || widget.visible) widget.show();
    switch (command.op) {
      case 'preview': {
        const g = this.fromHelper(command.gx, command.gy);
        const at = widget.toLocal(g.gx, g.gy);
        if (at) widget.sendEvent({ kind: 'preview', x: at.x, y: at.y, label: command.label });
        break;
      }
      case 'state':
        widget.sendEvent({ kind: 'state', state: command.state, label: command.label });
        break;
      case 'cancel_preview':
        widget.sendEvent({ kind: 'cancel_preview' });
        break;
      case 'answer':
        widget.sendEvent({ kind: 'answer', text: command.text });
        break;
      default:
        break;
    }
  }

  /** Shows the pill and waits for the answer. Running out the clock is no; so is a missing widget. */
  askConfirm(id: string, summary: string, detail: string, countdownS: number, target: { gx: number; gy: number } | null): Promise<{ approved: boolean; reason: ConfirmReason }> {
    const widget = this.deps.widget;
    if (!widget.open) return Promise.resolve({ approved: false, reason: 'no_widget' });
    this.answerConfirm('cancel');
    this.touchTurn();
    // A risky step must be seen: a hidden widget comes back for its pill (progress stays hidden).
    if (!widget.visible) this.showWidget();
    // Reaching for the pill is its answer, not a takeover: the helper holds takeover off meanwhile.
    this.setConfirmPending(true);
    return new Promise((resolve) => {
      const clock = new ConfirmClock(countdownS, Date.now());
      const timer = setInterval(() => {
        if (clock.expired(Date.now())) this.answerConfirm('timeout');
      }, 200);
      timer.unref?.();
      this.confirm = {
        id,
        clock,
        done: (reason) => {
          clearInterval(timer);
          this.confirm = null;
          this.setConfirmPending(false);
          widget.sendEvent({ kind: 'confirm_closed', id });
          resolve({ approved: reason === 'approve', reason });
        },
      };
      this.syncHelperArm();
      const g = target ? this.fromHelper(target.gx, target.gy) : null;
      const at = g ? widget.toLocal(g.gx, g.gy) : null;
      widget.sendEvent({ kind: 'confirm', confirm: { id, summary, detail, countdownS, at } });
    });
  }

  private answerConfirm(reason: ConfirmReason): void {
    this.confirm?.done(reason);
  }

  /** Whether the agent's own input could be what reached the widget: an /act runs or just ended,
      or the helper posted a tagged (COWK) event in the last OWN_INPUT_GRACE_MS. */
  async agentInputJustNow(): Promise<boolean> {
    const now = Date.now();
    if (this.acting || now - this.actingEndedAt < OWN_INPUT_GRACE_MS) return true;
    if (this.helper.state !== 'ready') return false;
    try {
      const answer = await this.helper.request('last_injection', {}, 2000);
      if (answer.acting === true) return true;
      const at = typeof answer.at === 'number' ? answer.at * 1000 : 0;
      return Date.now() - at < OWN_INPUT_GRACE_MS;
    } catch {
      // The helper can't say: count it as ours, so nothing slips through.
      return true;
    }
  }

  /** The widget's answer, hover or click. Clicks during or right after our own input are ignored. */
  async onConfirmAnswer(value: unknown): Promise<void> {
    const pending = this.confirm;
    if (!pending || typeof value !== 'object' || value === null) return;
    const v = value as { id?: unknown; choice?: unknown; hover?: unknown };
    if (v.id !== pending.id) return;
    const clickedAt = Date.now();
    if (typeof v.hover === 'boolean') pending.clock.hover(v.hover, clickedAt);
    if (v.choice !== 'approve' && v.choice !== 'cancel') return;
    if (await this.agentInputJustNow()) return;
    if (this.confirm !== pending) return;
    const answer = pending.clock.click(v.choice, clickedAt);
    if (answer) pending.done(answer);
  }

  /** The widget's typed request: refused right after the agent's own input, else main runs it
      (POST /api/v1/responses with computer: true and main's own headers) and streams it to the widget. */
  async onSubmit(value: unknown): Promise<boolean> {
    if (typeof value !== 'string' || !value.trim() || value.length > 8000) return false;
    if (await this.agentInputJustNow()) return false;
    this.turnOpen = true;
    this.setTurnBusy(true);
    this.talking = false;
    this.deps.tray.setListening(false);
    this.startTurn(value.trim());
    return true;
  }

  private startTurn(text: string): void {
    this.turn?.cancel();
    const saved = this.readSaved().conversationId;
    const conversationId = typeof saved === 'string' && saved ? saved : null;
    let retried = false;
    const run = (cid: string | null) => {
      const mine = runComputerTurn(this.deps, text, cid, (event) => {
        if (this.turn !== mine) return;
        // A conversation the server no longer has: start a new one, once.
        if (event.type === 'failed' && cid && !retried && (event.code === 'http_404' || event.code === 'conversation_not_found')) {
          retried = true;
          this.writeSaved({ conversationId: null });
          run(null);
          return;
        }
        if (event.type === 'started') this.writeSaved({ conversationId: event.conversationId });
        this.deps.widget.sendEvent({ kind: 'turn', event });
      }, () => this.touchTurn());
      this.turn = mine;
      void mine.done.then(() => {
        if (this.turn !== mine) return;
        this.turn = null;
        this.endTurn();
      });
    };
    run(conversationId);
  }

  /** Stops the widget's typed request, if one runs. */
  cancelTurn(): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    turn.cancel();
    this.endTurn();
  }

  private unthrottle(): void {
    const win = this.deps.mainWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.setBackgroundThrottling(false);
  }

  /** Anton's desktop tool: the handler for the bridge's /voice/anton. */
  setVoiceAnton(handle: (body: unknown) => Promise<unknown>): void {
    const first = this.voiceAnton === null;
    this.voiceAnton = handle;
    // Registered before the handler was set: tell the server this desktop answers Anton now.
    if (first && this.registered) void this.register().then(() => this.pushStatus());
  }

  /** Hands one of Anton's requests (tell, do, cancel) to the voice call in the app's window and waits for
      its answer, at most `timeoutMs`; null when there's no window, or no answer in time. */
  askMainWindow(request: { id: string }, timeoutMs: number): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: { code?: string; message?: string } } | null> {
    const win = this.deps.mainWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return Promise.resolve(null);
    // A cancel carries its own id: answers are matched by a key of main's, never the sender's alone.
    const key = `${request.id}:${Math.random().toString(36).slice(2, 10)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.antonPending.delete(key); resolve(null); }, timeoutMs);
      this.antonPending.set(key, (reply) => {
        clearTimeout(timer);
        this.antonPending.delete(key);
        const r = (reply && typeof reply === 'object' ? reply : null) as { ok?: unknown; result?: unknown; error?: unknown } | null;
        resolve(r ? { ok: r.ok === true, ...(r.result && typeof r.result === 'object' ? { result: r.result as Record<string, unknown> } : {}), ...(r.error && typeof r.error === 'object' ? { error: r.error as { code?: string; message?: string } } : {}) } : null);
      });
      win.webContents.send(IPC.COMPUTER_ANTON_REQUEST, key, request);
    });
  }

  /* Hands a call action to the app's window, which runs the voice call. */
  private controlCall(action: MainCallAction): boolean {
    const win = this.deps.mainWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return false;
    win.webContents.send(IPC.COMPUTER_CALL_CONTROL, action, Date.now());
    return true;
  }

  /** The app's window reported its call: on to the widget; a live call keeps the window running
      while hidden, and work the call runs counts as the turn. */
  onCallState(value: unknown): void {
    const call = parseCallState(value);
    if (!call) return;
    const live = call.phase === 'starting' || call.phase === 'live' || call.phase === 'ending';
    const win = this.deps.mainWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed() && (this.callLive !== live || this.callAsked)) {
      win.webContents.setBackgroundThrottling(!live);
    }
    this.callLive = live;
    this.voicePending = call.pending;
    this.callAsked = false;
    this.talking = live && call.micOn;
    this.deps.tray.setListening(this.talking);
    if (call.working && !this.callWorking) {
      this.callWorking = true;
      this.turnOpen = true;
      this.setTurnBusy(true);
    } else if (!call.working && this.callWorking) {
      this.callWorking = false;
      if (!this.turn) this.endTurn();
    } else if (call.working) {
      this.touchTurn();
    }
    this.syncHelperArm();
    this.deps.widget.sendEvent({ kind: 'call', call });
  }

  /* The whole turn counts as busy for the helper, so taking over works between batches too. */
  private setTurnBusy(busy: boolean): void {
    const was = this.turnBusy;
    this.turnBusy = busy;
    this.deps.tray.setBusy(busy || this.acting);
    if (this.turnIdle) clearTimeout(this.turnIdle);
    this.turnIdle = null;
    if (busy) this.touchTurn();
    if (busy || was) this.syncHelperArm();
  }

  /* When Esc twice counts (the owner's "double ESC doesn't work"): a live call, voice work pending, a turn open, a
     step acting or a confirm waiting. With none, Esc is the person's own key and the helper ignores it. */
  private armed(): boolean {
    return this.callLive || this.callWorking || this.voicePending || this.turnBusy || this.acting || Boolean(this.confirm);
  }

  /* The helper hears the turn's busy and whether Esc twice is armed (set_busy {busy, armed}), when either changes. */
  private syncHelperArm(): void {
    const next = { busy: this.turnBusy, armed: this.armed() };
    if (this.helperArm && this.helperArm.busy === next.busy && this.helperArm.armed === next.armed) return;
    if (this.helper.state !== 'ready') return;
    this.helperArm = next;
    void this.helper.request('set_busy', next, 2000).catch(() => { this.helperArm = null; });
  }

  /* Something happened in the turn: its idle clock starts over. A turn the
     idle clock had marked not busy, but that is still running, is busy again. */
  private touchTurn(): void {
    if (!this.turnBusy) {
      if (this.turnOpen) this.setTurnBusy(true);
      return;
    }
    if (this.turnIdle) clearTimeout(this.turnIdle);
    this.turnIdle = setTimeout(() => {
      diagnostic('main.computer-host', 'WARNING', 'computer_host_turn_went_idle');
      this.setTurnBusy(false);
    }, TURN_IDLE_MS);
    this.turnIdle.unref?.();
  }

  private setConfirmPending(pending: boolean): void {
    this.syncHelperArm();
    if (this.helper.state === 'ready') void this.helper.request('set_confirm_pending', { pending }, 2000).catch(() => undefined);
  }

  /** The widget window really gained or lost the keyboard (its focus and blur events). */
  widgetWindowFocus(focused: boolean): void {
    this.widgetWindowFocused = focused;
    this.setWidgetFocus(this.widgetWantsFocus && focused);
  }

  /** The widget saw its turn stream: text, progress or a tool's result. */
  turnActivity(): void {
    this.touchTurn();
  }

  /* The turn is over: the widget said so, it went away, or the feature turned off. */
  private endTurn(): void {
    this.turnOpen = false;
    this.setTurnBusy(false);
  }

  /** The widget's window closed or its page died: its turn is over and it holds no focus. */
  widgetGone(): void {
    this.widgetWantsFocus = false;
    this.widgetWindowFocused = false;
    this.setWidgetFocus(false);
    this.endTurn();
    this.answerConfirm('no_widget');
  }

  /* While the widget's own field or pill has the keyboard, the helper refuses keys and clicks. */
  private setWidgetFocus(focused: boolean): void {
    if (this.widgetFocused === focused) return;
    this.widgetFocused = focused;
    if (this.helper.state === 'ready') void this.helper.request('set_widget_focus', { focused }, 2000).catch(() => undefined);
  }

  // ---- IPC -----------------------------------------------------------------------------

  private fromMainWindow(event: IpcMainInvokeEvent): boolean {
    const win = this.deps.mainWindow();
    return !!win && !win.isDestroyed() && event.senderFrame !== null && event.senderFrame === win.webContents.mainFrame;
  }

  private fromWidget(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return this.deps.widget.isWidget(event.sender, event.senderFrame);
  }

  registerIpc(ipc: IpcMain): void {
    const settings = (channel: string, run: (...args: unknown[]) => unknown) => {
      ipc.handle(channel, (event, ...args) => {
        if (!this.fromMainWindow(event)) throw new Error('refused');
        return run(...args);
      });
    };
    settings(IPC.COMPUTER_STATUS_GET, () => this.recheck());
    settings(IPC.COMPUTER_REFRESH, () => this.refresh().then(() => this.status()));
    settings(IPC.COMPUTER_SET_SHORTCUT, (value) => this.setShortcut(value));
    settings(IPC.COMPUTER_OPEN_PRIVACY, (pane) => this.openPrivacy(pane as PrivacyPane));
    settings(IPC.COMPUTER_REQUEST_PERMISSION, async (kind) => {
      if (kind === 'microphone') await this.deps.askMicrophone();
      else if ((kind === 'screen' || kind === 'accessibility') && this.helper.state === 'ready') {
        const answer = await this.helper.request('request_permission', { kind }, 60_000).catch(() => null);
        if (answer?.permissions) this.absorbStatus({ permissions: answer.permissions });
      } else if (kind !== 'screen' && kind !== 'accessibility') throw new Error('bad permission');
      this.pushStatus();
      return this.status();
    });

    const widget = (channel: string, run: (value: unknown) => void) => {
      ipc.on(channel, (event, value) => {
        if (!this.fromWidget(event)) return;
        run(value);
      });
    };
    widget(IPC.COMPUTER_CONFIRM_ANSWER, (value) => void this.onConfirmAnswer(value));
    widget(IPC.COMPUTER_PILL_RECT, (value) => {
      const v = (value ?? {}) as { rect?: unknown; focus?: unknown };
      const focus = v.focus === true;
      this.deps.widget.setPill(parsePillRect(v.rect ?? null), focus);
      this.widgetWantsFocus = focus;
      this.setWidgetFocus(focus && this.widgetWindowFocused);
    });
    ipc.handle(IPC.COMPUTER_SUBMIT_TEXT, (event, value) => (this.fromWidget(event) ? this.onSubmit(value) : false));
    widget(IPC.COMPUTER_TURN_ENDED, () => { if (!this.turn && !this.callWorking) this.endTurn(); });
    widget(IPC.COMPUTER_TURN_CANCEL, () => this.cancelTurn());
    widget(IPC.COMPUTER_CALL_REQUEST, (value) => {
      const action = parseCallAction(value);
      if (action) this.controlCall(action);
    });
    widget(IPC.COMPUTER_VOICE_AVAILABLE, (value) => { this.voiceOk = value === true; });
    ipc.on(IPC.COMPUTER_CALL_STATE, (event, value) => {
      const win = this.deps.mainWindow();
      if (!win || win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) return;
      this.onCallState(value);
    });
    ipc.on(IPC.COMPUTER_ANTON_REPLY, (event, key, reply) => {
      const win = this.deps.mainWindow();
      if (!win || win.isDestroyed() || event.senderFrame !== win.webContents.mainFrame) return;
      if (typeof key === 'string') this.antonPending.get(key)?.(reply);
    });
    widget(IPC.COMPUTER_TURN_ACTIVITY, () => this.turnActivity());
    // The orb's dock: only the widget's own page asks, about a widget the canvas minimized.
    ipc.handle(IPC.COMPUTER_WIDGET_DOCK, (event, value) => {
      if (!this.fromWidget(event)) return { ok: false };
      const v = (value ?? {}) as { id?: unknown; op?: unknown };
      const op = v.op === 'restore' || v.op === 'show' || v.op === 'close' ? v.op : null;
      if (typeof v.id !== 'number' || !op || !this.dockHandler) return { ok: false };
      const out = this.dockHandler(v.id, op);
      const at = out.at ? this.deps.widget.toLocal(out.at.x, out.at.y) : null;
      return { ok: out.ok, ...(at ? { at } : {}) };
    });
    widget(IPC.COMPUTER_ORB_MENU, (value) => {
      const v = (value ?? {}) as { x?: unknown; y?: unknown };
      if (typeof v.x === 'number' && typeof v.y === 'number' && Number.isFinite(v.x) && Number.isFinite(v.y)) this.orbMenu(v.x, v.y);
    });
    widget(IPC.COMPUTER_TRAY_LABELS, (value) => {
      const labels = parseTrayLabels(value);
      if (labels) this.deps.tray.setLabels(labels);
    });
  }

  /* The dock (widget-dock.ts): the floating widgets' canvas answers the orb's asks; its list rides with the page. */
  private dockHandler: ((id: number, op: DockOp) => { ok: boolean; at?: { x: number; y: number } }) | null = null;

  /** The canvas that keeps the minimized widgets (voice-widgets.ts), once it exists. */
  setDock(handler: (id: number, op: DockOp) => { ok: boolean; at?: { x: number; y: number } }): void {
    this.dockHandler = handler;
  }

  /** The minimized widgets changed: the orb's pip and list. Kept for the page's next load. */
  dockChanged(items: DockItem[]): void {
    this.deps.widget.setSticky({ kind: 'dock', items });
  }

  /** A minimized widget restored by voice: its dot flies out of the orb to this global point (the window's centre), as
   *  a press on it in the dock does. False when the orb isn't on screen (the window just shows). */
  dockFlewOut(id: number, at: { x: number; y: number }): boolean {
    const widget = this.deps.widget;
    if (!widget.open || !widget.visible) return false;
    const local = widget.toLocal(at.x, at.y);
    if (!local) return false;
    widget.sendEvent({ kind: 'dock_out', id, x: local.x, y: local.y });
    return true;
  }

  /** A widget was just minimized from this global point: its dot flies from there into the orb. */
  dockFlewIn(id: number, at: { x: number; y: number }): void {
    const widget = this.deps.widget;
    if (!widget.open || !widget.visible) return;
    const local = widget.toLocal(at.x, at.y);
    if (local) widget.sendEvent({ kind: 'dock_in', id, x: local.x, y: local.y });
  }

  /** The organization's icon changed (a data: URI), or went back to the stock bear (null). */
  setBrandIcon(icon: string | null): void {
    this.brandIcon = icon;
    this.deps.tray.setBrand(icon);
    if (this.enabled) this.deps.widget.setSticky({ kind: 'brand', icon });
  }

  /** Shows the widget again, or hides it (the tray's Show/Hide widget, the orb's Hide). */
  toggleWidget(): void {
    if (this.deps.widget.visible) this.hideWidget();
    else this.showWidget();
  }

  hideWidget(): void {
    this.deps.widget.hide();
    this.deps.tray.setWidgetShown(false);
    this.setWidgetHidden(true);
  }

  private showWidget(): void {
    this.deps.widget.show();
    this.deps.tray.setWidgetShown(true);
    this.setWidgetHidden(false);
  }

  /* One voice surface at a time: the app's window hears whether the widget
     is up, and shows its own voice card only while it isn't. */
  private setWidgetHidden(hidden: boolean): void {
    if (this.widgetHidden === hidden) return;
    this.widgetHidden = hidden;
    this.pushStatus();
  }

  openSettings(): void {
    this.deps.showSettings();
  }

  /** "Turn off Talk to your Mac": saves computer_control_enabled = false the
      way the Settings switch does, then follows the switch, which tears
      everything down. Re-enabled from Settings. */
  async turnOffFeature(): Promise<boolean> {
    const port = this.deps.serverPort();
    if (!port) return false;
    try {
      const res = await this.deps.fetch(`http://127.0.0.1:${port}${SETTINGS_PATH}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...this.deps.authHeader() },
        body: JSON.stringify({ values: { computer_control_enabled: false } }),
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      if (!res.ok) {
        diagnostic('main.computer-host', 'WARNING', 'computer_host_turn_off_refused', { status: res.status });
        return false;
      }
    } catch (error) {
      diagnostic('main.computer-host', 'WARNING', 'computer_host_turn_off_failed', error);
      return false;
    }
    await this.refresh();
    return true;
  }

  /** The orb's right-click menu, at a point of the widget's page. */
  orbMenu(x: number, y: number): void {
    const menu = this.deps.buildMenu(orbMenuTemplate(this.deps.tray.currentLabels, {
      hide: () => this.hideWidget(),
      type: () => this.trayType(),
      settings: () => this.openSettings(),
      turnOff: () => void this.turnOffFeature(),
    }));
    this.deps.widget.popup(menu, x, y);
  }

  /** The tray's actions. */
  trayType(): void {
    this.showWidget();
    this.deps.widget.sendEvent({ kind: 'type' });
  }

  async trayStop(): Promise<void> {
    if (this.helper.state === 'ready') await this.helper.request('stop', {}, 5000).catch(() => undefined);
    this.answerConfirm('cancel');
    this.cancelTurn();
    // The call's computer task too; the call goes on.
    this.controlCall('stop_task');
    this.deps.widget.sendEvent({ kind: 'stop' });
  }

  helperState(): HelperStatus {
    return this.helper.state;
  }
}
