/*
 * Computer control on macOS ("Talk to your Mac", ENG-5748): the OS pieces
 * behind ComputerPlatform (computer-platform.ts). This is the code that ran
 * the Mac before ENG-5822, moved here unchanged:
 *
 * - the Swift helper (native/computer-helper): Contents/Resources/computer-helper
 *   in a packaged app, the SwiftPM build folder in a run from the repository;
 * - the installed apps: the .app bundles in the app folders, Finder, and their
 *   bundle ids from one Spotlight query; `open -a` opens one (execFile, never a shell);
 * - a browser's tabs through JavaScript for Automation (browser-tabs.ts);
 * - System Settings' privacy panes, Electron's microphone prompt;
 * - keys and screen space as the contract has them: a Mac's.
 */

import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_TALK_SHORTCUT, PRIVACY_PANE_URLS, TALK_SHORTCUT_CHOICES } from '../shared/computer-contract';
import type { InstalledApp } from './computer-actions';
import { createBrowserTabs } from './browser-tabs';
import type { ComputerPlatform, ExecFile, HelperLocation, PlatformDeps } from './computer-platform';

export const HELPER_BINARY_NAME = 'CoworkComputerHelper';

/** The nearest folder at or above `from` that holds a package.json, or `from`. */
export function repositoryRoot(from: string, exists: (file: string) => boolean): string {
  let dir = path.resolve(from);
  for (;;) {
    if (exists(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(from);
    dir = parent;
  }
}

/** Where the Swift helper is: Contents/Resources/computer-helper in a
    packaged app, the SwiftPM build folder in a run from the repository. Null
    when there is none. */
export function darwinHelperBinaryPath(opts: HelperLocation): string | null {
  const exists = opts.exists ?? ((file: string) => fs.existsSync(file));
  if (opts.packaged) {
    const file = path.join(opts.resourcesPath, 'computer-helper', HELPER_BINARY_NAME);
    return exists(file) ? file : null;
  }
  /* A run from the repository: `electron dist/main/main/index.js` makes
     app.getAppPath() that script's folder, not the repository, so look up
     from it for the folder holding package.json. The SwiftPM outputs come
     first: `build/computer-helper` is the packaging step's copy and goes
     stale as soon as the helper is rebuilt. */
  const root = repositoryRoot(opts.appPath, exists);
  const candidates = [
    path.join(root, 'native', 'computer-helper', '.build', 'release', HELPER_BINARY_NAME),
    path.join(root, 'native', 'computer-helper', '.build', 'debug', HELPER_BINARY_NAME),
    path.join(root, 'build', 'computer-helper', HELPER_BINARY_NAME),
  ];
  return candidates.find((file) => exists(file)) ?? null;
}

export function appFolders(home: string): string[] {
  return [
    '/Applications',
    '/Applications/Utilities',
    `${home}/Applications`,
    '/System/Applications',
    '/System/Applications/Utilities',
  ];
}

export async function installedApps(deps: { home: string; listDir: (dir: string) => Promise<string[]> }): Promise<InstalledApp[]> {
  const found: InstalledApp[] = [];
  const seen = new Set<string>();
  for (const dir of appFolders(deps.home)) {
    let entries: string[];
    try { entries = await deps.listDir(dir); } catch { entries = []; }
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.app')) continue;
      const name = entry.slice(0, -4);
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      found.push({ name, path: `${dir}/${entry}` });
    }
  }
  return found;
}

// Finder lives outside the app folders.
const FINDER: InstalledApp = { name: 'Finder', path: '/System/Library/CoreServices/Finder.app', bundle: 'com.apple.finder' };
const MDFIND_QUERY = "kMDItemContentType == 'com.apple.application-bundle'";

/** `mdfind -attr kMDItemCFBundleIdentifier` lines as path -> bundle id. */
export function parseBundleIds(stdout: string): Map<string, string> {
  const ids = new Map<string, string>();
  for (const line of String(stdout || '').split('\n')) {
    const m = /^(\/.+?\.app)\s+kMDItemCFBundleIdentifier = "?([\w.-]+)"?\s*$/.exec(line);
    if (m && m[2] !== '(null)') ids.set(m[1], m[2]);
  }
  return ids;
}

/** The .app bundles in the app folders and Finder, names and bundle ids only
    (the ids from one Spotlight query, when it answers within 3 s). */
export async function readMacApps(deps: { home: string; listDir: (dir: string) => Promise<string[]>; execFile: ExecFile }): Promise<InstalledApp[]> {
  const found = await installedApps(deps);
  if (!found.some((a) => a.name.toLowerCase() === 'finder')) found.push({ ...FINDER });
  let ids = new Map<string, string>();
  try {
    const { stdout } = await deps.execFile('mdfind', ['-attr', 'kMDItemCFBundleIdentifier', MDFIND_QUERY], { timeout: 3_000 });
    ids = parseBundleIds(stdout);
  } catch { /* names alone, then */ }
  return found.map((a) => (ids.has(a.path) ? { ...a, bundle: ids.get(a.path) } : a));
}

const noExec: ExecFile = async () => { throw new Error('no execFile'); };

export function darwinPlatform(deps: PlatformDeps): ComputerPlatform {
  const execFile = deps.execFile ?? noExec;
  const listDir = deps.listDir ?? (async () => []);
  const home = deps.home ?? '';
  return {
    os: 'darwin',
    noun: 'Mac',
    helperBinaryPath: darwinHelperBinaryPath,
    defaultTalkShortcut: DEFAULT_TALK_SHORTCUT,
    talkShortcutChoices: TALK_SHORTCUT_CHOICES,
    asks: ['screen', 'accessibility', 'microphone'],
    privacyPaneUrl: (pane) => PRIVACY_PANE_URLS[pane] ?? null,
    // The contract speaks a Mac's keyboard.
    templateTrayIcons: true,
    mapKeys: (keys) => [...keys],
    refusesChord: () => false,
    readApps: () => readMacApps({ home, listDir, execFile }),
    // The shared ranking alone: a Mac's matching is as it was.
    appMatch: {},
    launchApp: async (app) => { await execFile('open', ['-a', app.path], { timeout: 15_000 }); },
    browserTabs: () => createBrowserTabs({ run: (file, args, options) => execFile(file, args, options), appName: deps.appName ?? 'Cowork' }),
    taskbarDark: async () => null,
    screenGranted: () => deps.screenStatus?.() === 'granted',
    accessibilityGranted: () => deps.accessibilityTrusted?.() ?? false,
    askMicrophone: async () => (deps.askForMediaAccess ? deps.askForMediaAccess('microphone') : false),
    // Electron's DIPs are Quartz points on a Mac: the helper's own space.
    toHelperRect: (rect) => rect,
    fromHelperPoint: (point) => point,
  };
}
