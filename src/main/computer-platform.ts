/*
 * Computer control's one seam between the shared voice agent and the
 * operating system (ENG-5822): everything that differs between "Talk to your
 * Mac" and "Talk to your PC" sits behind ComputerPlatform, with one
 * implementation per OS (computer-platform-darwin.ts, computer-platform-win32.ts).
 *
 * Everything else is shared and never asks which OS it runs on: the bridge,
 * the helper's supervision, the voice steps (computer-nav.ts), the widget, the
 * tray, and the whole renderer voice agent (src/renderer/cowork/lib/voice/,
 * which a test keeps free of platform checks). Shared code asks capability
 * questions instead: is there a helper (`helperBinaryPath` not null), is there
 * an app catalog, can this browser's tabs be listed (`tabs.handles`).
 *
 * The pieces:
 * - where the helper binary is (a packaged app's resources, or a run from the
 *   repository);
 * - the talk shortcut's default and choices;
 * - which permissions the OS asks the person for, and the settings page for each;
 * - key names: the contract speaks a Mac's keyboard (cmd), Windows presses Ctrl;
 * - the installed apps and how one opens;
 * - a browser's tabs (AppleScript on a Mac, the tab strip through UI Automation on Windows);
 * - the microphone prompt;
 * - screen space: Electron's DIPs against the helper's coordinates (the same on
 *   a Mac; physical pixels on Windows).
 */

import type { ComputerOs, PrivacyPane } from '../shared/computer-contract';
import type { AppMatchOptions, InstalledApp } from './computer-actions';
import type { BrowserTabs } from './browser-tabs';
import { darwinPlatform, darwinHelperBinaryPath } from './computer-platform-darwin';
import { win32Platform, win32HelperBinaryPath } from './computer-platform-win32';

export type ExecFile = (file: string, args: string[], options?: { timeout?: number }) => Promise<{ stdout: string; stderr: string }>;
export type HelperRequest = (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>;

export interface HelperLocation {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  exists?: (file: string) => boolean;
}

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }

/** What the OS pieces use: given by app.ts, faked by tests. Every one is optional. */
export interface PlatformDeps {
  execFile?: ExecFile;
  listDir?: (dir: string) => Promise<string[]>;
  home?: string;
  /** This app's own name, for words to the person. */
  appName?: string;
  /** The running helper's requests, or null while it doesn't run. */
  helper?: () => HelperRequest | null;
  /** Electron's microphone prompt (macOS only). */
  askForMediaAccess?: (kind: 'microphone') => Promise<boolean>;
  microphoneStatus?: () => string;
  /** systemPreferences.getMediaAccessStatus('screen') (macOS). */
  screenStatus?: () => string;
  /** systemPreferences.isTrustedAccessibilityClient(false): macOS only, it throws elsewhere. */
  accessibilityTrusted?: () => boolean;
  /** Electron's screen conversions (Windows and Linux only). */
  screen?: {
    dipToScreenRect(window: null, rect: Rect): Rect;
    screenToDipPoint(point: Point): Point;
  };
}

export interface ComputerPlatform {
  os: ComputerOs;
  /** What the person's computer is called in words to the agent ("this Mac", "this PC"). */
  noun: 'Mac' | 'PC';
  /** Where the helper binary is, or null when this build has none. */
  helperBinaryPath(at: HelperLocation): string | null;
  defaultTalkShortcut: string;
  talkShortcutChoices: readonly string[];
  /** The permissions the OS asks the person for: the rows Settings shows. */
  asks: readonly PrivacyPane[];
  /** The OS settings page for a permission, or null when it has none. */
  privacyPaneUrl(pane: PrivacyPane): string | null;
  /** The contract's key names (a Mac's keyboard) as this OS's helper presses them. */
  mapKeys(keys: readonly string[]): string[];
  /** A chord, after mapKeys, that this OS refuses on top of the contract's list. */
  refusesChord(keys: readonly string[]): boolean;
  /** Whether the tray draws template images in its own ink (a Mac's menu bar). */
  templateTrayIcons: boolean;
  /** The installed apps, read fresh (createAppCatalog caches them). Empty when the OS can't list them. */
  readApps(): Promise<InstalledApp[]>;
  /** How app names are matched against readApps' list, beyond the shared ranking. */
  appMatch: AppMatchOptions;
  /** Opens one app readApps listed. Throws when it didn't open. */
  launchApp(app: InstalledApp): Promise<void>;
  /** A browser's tabs, or null where they can't be listed. */
  browserTabs(): BrowserTabs | null;
  /** Whether the taskbar is dark, where the OS themes it apart from apps (Windows'
      SystemUsesLightTheme); null to follow the app theme (a Mac's menu bar, or unknown). */
  taskbarDark(): Promise<boolean | null>;
  /** Whether this app may record the screen, as the OS answers main (the helper's own answer can differ). */
  screenGranted(): boolean;
  /** Whether this app may use accessibility, as the OS answers main. */
  accessibilityGranted(): boolean;
  /** Asks for the microphone; resolves whether it is allowed now. */
  askMicrophone(): Promise<boolean>;
  /** A rect in Electron's global DIPs as the helper measures the screen. */
  toHelperRect(rect: Rect): Rect;
  /** A point the helper gave, in Electron's global DIPs. */
  fromHelperPoint(point: Point): Point;
}

/** The OS a helper exists for, or null. */
export function computerOsOf(platform: NodeJS.Platform | string): ComputerOs | null {
  return platform === 'darwin' || platform === 'win32' ? platform : null;
}

/** This OS's computer-control platform, or null where there is no helper at all (Linux, the web). */
export function computerPlatform(platform: NodeJS.Platform | string, deps: PlatformDeps = {}): ComputerPlatform | null {
  const os = computerOsOf(platform);
  if (os === 'darwin') return darwinPlatform(deps);
  if (os === 'win32') return win32Platform(deps);
  return null;
}

/** The helper binary for `platform`, or null: what computer-helper.ts's helperBinaryPath answers. */
export function platformHelperBinaryPath(platform: NodeJS.Platform | string, at: HelperLocation): string | null {
  const os = computerOsOf(platform);
  if (os === 'darwin') return darwinHelperBinaryPath(at);
  if (os === 'win32') return win32HelperBinaryPath(at);
  return null;
}
