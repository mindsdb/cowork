/*
 * Computer control on Windows ("Talk to your PC", ENG-5822): the OS pieces
 * behind ComputerPlatform (computer-platform.ts). Everything else, the voice
 * agent included, is the Mac's.
 *
 * - The helper is native/computer-helper-windows (C#, UI Automation), the
 *   same protocol and contract as the Swift one: resources\computer-helper in
 *   a packaged app, build\computer-helper-windows in a run from the repository.
 * - The installed apps are the Start menu's (Get-StartApps: names and
 *   AppUserModelIDs); one opens through explorer.exe shell:AppsFolder\<id>.
 *   Both run through execFile, never a shell, the id as one argument.
 * - A browser's tabs come from its tab strip, which the helper reads and
 *   selects through UI Automation (browser-tabs-win32.ts).
 * - No permission is asked beyond the microphone (Settings > Privacy >
 *   Microphone). An app running as administrator can't be controlled: the
 *   helper says so (UIPI).
 * - Keys: the contract's cmd is Ctrl here; Ctrl+Shift+Esc (Task Manager) and
 *   Ctrl+Alt+Delete are refused on top of the contract's list.
 * - Screen space: the helper is per-monitor DPI aware and measures in
 *   physical pixels; Electron measures in DIPs. Electron's screen converts.
 */

import * as fs from 'fs';
import * as path from 'path';
import { normalizeKey, WINDOWS_TALK_SHORTCUT_CHOICES, type PrivacyPane } from '../shared/computer-contract';
import type { AppMatchOptions, InstalledApp } from './computer-actions';
import { createHelperBrowserTabs } from './browser-tabs-win32';
import { repositoryRoot } from './computer-platform-darwin';
import type { ComputerPlatform, ExecFile, HelperLocation, PlatformDeps } from './computer-platform';

export const WINDOWS_HELPER_BINARY_NAME = 'CoworkComputerHelper.exe';

/** The Windows helper: resources\computer-helper in a packaged app, the
    build script's output in a run from the repository. Null when there is none. */
export function win32HelperBinaryPath(opts: HelperLocation): string | null {
  const exists = opts.exists ?? ((file: string) => fs.existsSync(file));
  if (opts.packaged) {
    const file = path.join(opts.resourcesPath, 'computer-helper', WINDOWS_HELPER_BINARY_NAME);
    return exists(file) ? file : null;
  }
  const root = repositoryRoot(opts.appPath, exists);
  const file = path.join(root, 'build', 'computer-helper-windows', WINDOWS_HELPER_BINARY_NAME);
  return exists(file) ? file : null;
}

/** Windows Settings pages, for the one permission Windows asks for. */
const SETTINGS_PAGES: Partial<Record<PrivacyPane, string>> = {
  microphone: 'ms-settings:privacy-microphone',
};

/* The Windows key's names. The shared aliases read meta and super as a Mac's cmd. */
const WIN_KEY = new Set(['win', 'windows', 'meta', 'super', 'lwin']);

/** Keys as Windows presses them (contract v1.6, the set anton sends on
    win32): modifiers ctrl, alt, shift and win; a stray cmd is Ctrl; fn has
    no key; a key named twice is pressed once. `delete` and `del` are the
    Delete key and `backspace` is Backspace there, which the helper reads. */
export function windowsKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of keys) {
    const lower = raw.trim().toLowerCase();
    const k = WIN_KEY.has(lower) ? 'win' : normalizeKey(raw);
    if (k === 'fn') continue;
    const key = k === 'cmd' ? 'ctrl' : k;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/* Windows' own lock, sign-out and Task Manager chords. Ctrl+Alt+Delete can't
   be sent by an app anyway; it is refused so the answer says why. */
const WINDOWS_REFUSED: ReadonlyArray<{ modifiers: readonly string[]; key: string }> = [
  { modifiers: ['ctrl', 'shift'], key: 'escape' },
  { modifiers: ['ctrl', 'alt'], key: 'delete' },
  { modifiers: ['win'], key: 'l' },
];
/* Windows' names for the Delete key. */
const DELETE_KEY = new Set(['delete', 'del', 'forwarddelete']);

/** Whether Windows keys (after windowsKeys) hold one of Windows' refused chords. */
export function windowsRefusesChord(keys: readonly string[]): boolean {
  const all = new Set(windowsKeys(keys).map((k) => (DELETE_KEY.has(k) ? 'delete' : k)));
  return WINDOWS_REFUSED.some((chord) => all.has(chord.key) && chord.modifiers.every((m) => all.has(m)));
}

/* UTF-8 out, as windows-signatures.mjs does: the console's code page would garble app names
   outside it ("Café", "微信"). */
export const START_APPS_COMMAND = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress';

/** Get-StartApps' JSON (one object or a list) as installed apps. `path` carries the
    AppUserModelID the Start menu opens. `bundle` is what the helper reads a running app by:
    the lowercased exe name when the entry is an .exe path ("notepad++.exe"), else none, so
    the app is read by its name ("Word" is the running "Microsoft Word"). The helper also
    takes an AppUserModelID, but the read checks the app it got by name or exe name.
    Uninstallers and doubles left out. */
export function parseStartApps(stdout: string): InstalledApp[] {
  let parsed: unknown;
  try { parsed = JSON.parse(String(stdout || '').trim() || '[]'); } catch { return []; }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const seen = new Set<string>();
  const out: InstalledApp[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const name = String((row as Record<string, unknown>).Name ?? '').trim();
    const id = String((row as Record<string, unknown>).AppID ?? '').trim();
    if (!name || !id || !isAppId(id) || /^uninstall\b/i.test(name)) continue;
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const exe = /\.exe$/i.test(id) ? id.split(/[\\/]/).pop()!.toLowerCase() : '';
    out.push(exe ? { name, path: id, bundle: exe } : { name, path: id });
  }
  return out;
}

/* The taskbar's theme: SystemUsesLightTheme, apart from the apps' (AppsUseLightTheme, which
   nativeTheme.shouldUseDarkColors follows). A dark taskbar with light apps is Windows' default. */
export const PERSONALIZE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';

/** reg.exe's answer for SystemUsesLightTheme: dark when it is 0, null when it isn't there. */
export function taskbarDarkFrom(stdout: string): boolean | null {
  const m = /SystemUsesLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(String(stdout || ''));
  return m ? parseInt(m[1], 16) === 0 : null;
}

/** How a spoken name picks a Start menu app (the helper's AppMatch does the same). */
export const WINDOWS_APP_MATCH: AppMatchOptions = { preferApps: true, shorterWins: true, dropVendor: true };

/** An AppUserModelID or a path Get-StartApps lists: printable, no quotes, bounded. */
export function isAppId(id: string): boolean {
  return id.length > 0 && id.length <= 512 && ![...id].some((c) => c.charCodeAt(0) < 0x20 || '"<>|'.includes(c));
}

/** Opens a Start menu app by its id. explorer.exe exits with 1 even when it opened the app. */
export async function launchStartApp(execFile: ExecFile, app: InstalledApp): Promise<void> {
  if (!isAppId(app.path)) throw new Error('bad app id');
  try {
    await execFile('explorer.exe', [`shell:AppsFolder\\${app.path}`], { timeout: 15_000 });
  } catch (error) {
    if ((error as { code?: unknown })?.code !== 1) throw error;
  }
}

const noExec: ExecFile = async () => { throw new Error('no execFile'); };

export function win32Platform(deps: PlatformDeps): ComputerPlatform {
  const execFile = deps.execFile ?? noExec;
  return {
    os: 'win32',
    noun: 'PC',
    helperBinaryPath: win32HelperBinaryPath,
    defaultTalkShortcut: WINDOWS_TALK_SHORTCUT_CHOICES[0],
    talkShortcutChoices: WINDOWS_TALK_SHORTCUT_CHOICES,
    asks: ['microphone'],
    privacyPaneUrl: (pane) => SETTINGS_PAGES[pane] ?? null,
    templateTrayIcons: false,
    mapKeys: windowsKeys,
    refusesChord: windowsRefusesChord,
    readApps: async () => {
      try {
        const { stdout } = await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', START_APPS_COMMAND], { timeout: 15_000 });
        return parseStartApps(stdout);
      } catch {
        return [];
      }
    },
    // The Start menu lists uninstallers, help and docs beside apps, and families of
    // one app ("Microsoft Edge", "Microsoft Edge Dev").
    appMatch: WINDOWS_APP_MATCH,
    launchApp: (app) => launchStartApp(execFile, app),
    browserTabs: () => createHelperBrowserTabs({ helper: deps.helper ?? (() => null) }),
    // Windows asks when the microphone is first used; Settings is where the person allows it.
    taskbarDark: async () => {
      try {
        const { stdout } = await execFile('reg.exe', ['query', PERSONALIZE_KEY, '/v', 'SystemUsesLightTheme'], { timeout: 5_000 });
        return taskbarDarkFrom(stdout);
      } catch {
        return null;
      }
    },
    // Windows asks for neither: the helper reports both as allowed.
    screenGranted: () => true,
    accessibilityGranted: () => true,
    askMicrophone: async () => deps.microphoneStatus?.() === 'granted',
    toHelperRect: (rect) => (deps.screen ? deps.screen.dipToScreenRect(null, rect) : rect),
    fromHelperPoint: (point) => (deps.screen ? deps.screen.screenToDipPoint(point) : point),
  };
}
