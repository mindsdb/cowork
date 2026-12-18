import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { IPC } from '../shared/ipc-channels';

// The voice call's actions on the person's own computer (ENG-5766): open an
// installed app, and bring this app's own window to the front (show_cowork:
// "open Cowork", "show me what you did", "go back to the app"). The voice operator offers it only to a desktop app on a Mac
// (the renderer lists it in `capabilities`, host.ts), and the renderer reaches
// it only through IPC.COMPUTER_ACTION, which answers the app's own main frame
// alone. Anything more (starting a Zoom call, ENG-5770) goes through the
// accessibility-tree loop in computer-nav.ts.
//
// - Nothing here runs a shell: `open` runs through execFile.
// - open_app opens only an app that is installed: the name is matched against
//   the .app bundles in /Applications, ~/Applications and /System/Applications
//   (and their Utilities folders), and the bundle's path is what `open -a` gets.
// - This app itself is never opened that way, nor acted on through the
//   helper: open_app with one of its names ("Cowork", "MindsHub Cowork", the
//   running app's own name, "Electron" in a dev run) shows and focuses its
//   main window, as show_cowork does.

export const COMPUTER_ACTIONS = ['open_app', 'show_cowork'] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

export const NOT_ON_THIS_COMPUTER = 'That only works in the desktop app on a Mac.';

export interface InstalledApp {
  name: string;
  path: string;
  /** Its bundle id, where Spotlight knows it ("us.zoom.xos"). */
  bundle?: string;
}

type ExecFile = (file: string, args: string[], options?: { timeout?: number }) => Promise<{ stdout: string; stderr: string }>;

export interface ComputerDeps {
  platform: NodeJS.Platform;
  home: string;
  // The .app bundle names in a folder ([] when it can't be read).
  listDir: (dir: string) => Promise<string[]>;
  execFile: ExecFile;
  // Shows and focuses this app's main window (show, focus, app.focus({steal})); the name it goes by.
  showApp?: () => void;
  appName?: string;
  // The names this app answers to: its product name, the running process's name.
  ownNames?: string[];
  // The cached installed apps (createAppCatalog); without it, the folders are read each time.
  catalog?: { list: () => Promise<InstalledApp[]> };
}

// What a person calls this app, besides its own names.
const OWN_NAMES = ['cowork', 'mindshub cowork', 'mindshub', 'minds hub', 'anton', 'app', 'this app'];

/** Whether `asked` names this app itself ("Cowork", "MindsHub", "the app", its process's name). */
export function isOwnApp(asked: unknown, ownNames: string[] = []): boolean {
  const wanted = normalizeAppName(String(asked ?? ''));
  if (!wanted) return false;
  return [...OWN_NAMES, ...ownNames.map(normalizeAppName)].filter(Boolean).includes(wanted);
}

/** show_cowork: this app's main window, shown and focused. */
export function showCowork(deps: Pick<ComputerDeps, 'showApp' | 'appName'>): string {
  const name = deps.appName || 'Cowork';
  if (!deps.showApp) return NOT_ON_THIS_COMPUTER;
  try {
    deps.showApp();
  } catch {
    return `${name} didn't come to the front.`;
  }
  return `${name} is in front.`;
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

export async function installedApps(deps: Pick<ComputerDeps, 'home' | 'listDir'>): Promise<InstalledApp[]> {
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

// How often the installed apps are read again.
export const APP_CATALOG_MS = 10 * 60_000;

/**
 * The installed apps, read at start and every APP_CATALOG_MS: the .app
 * bundles in the app folders and Finder, names and bundle ids only (the
 * ids from one Spotlight query, when it answers within 3 s).
 */
export function createAppCatalog(deps: Pick<ComputerDeps, 'platform' | 'home' | 'listDir' | 'execFile'>, now: () => number = Date.now) {
  let apps: InstalledApp[] = [];
  let at = -Infinity;
  let reading: Promise<InstalledApp[]> | null = null;
  async function read(): Promise<InstalledApp[]> {
    const found = await installedApps(deps);
    if (!found.some((a) => a.name.toLowerCase() === 'finder')) found.push({ ...FINDER });
    let ids = new Map<string, string>();
    try {
      const { stdout } = await deps.execFile('mdfind', ['-attr', 'kMDItemCFBundleIdentifier', MDFIND_QUERY], { timeout: 3_000 });
      ids = parseBundleIds(stdout);
    } catch { /* names alone, then */ }
    return found.map((a) => (ids.has(a.path) ? { ...a, bundle: ids.get(a.path) } : a));
  }
  async function refresh(): Promise<InstalledApp[]> {
    if (deps.platform !== 'darwin') return [];
    reading ??= read().then((list) => { apps = list; at = now(); return list; }).finally(() => { reading = null; });
    return reading;
  }
  return {
    refresh,
    /** The list, read first when it never was or is older than APP_CATALOG_MS. */
    async list(): Promise<InstalledApp[]> {
      if (!apps.length || now() - at > APP_CATALOG_MS) return refresh().catch(() => apps);
      return apps;
    },
    /** Reads now and every APP_CATALOG_MS; the returned function stops it. */
    start(): () => void {
      void refresh().catch(() => {});
      const timer = setInterval(() => { void refresh().catch(() => {}); }, APP_CATALOG_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
export type AppCatalog = ReturnType<typeof createAppCatalog>;

/** The names a person would say, for the operator ("Zoom", not "zoom.us"); at most `most`. */
export function appNames(apps: InstalledApp[], most = 300): string[] {
  return [...new Set(apps.map(spokenName))].sort((a, b) => a.localeCompare(b)).slice(0, most);
}

/** An app name the server or the person gave, resolved to one installed app (for the step loop). */
export function resolveApp(asked: string, apps: InstalledApp[]): { app: { name: string; bundle: string } } | { ambiguous: string[] } | { none: true } {
  const match = matchApp(asked, apps);
  if ('app' in match) return { app: { name: spokenName(match.app), bundle: match.app.bundle || '' } };
  if ('ambiguous' in match) return { ambiguous: match.ambiguous.slice(0, 5).map(spokenName) };
  return match;
}

/** Lowercase words: ".app" off, and anything not a letter or digit a space ("zoom.us" -> "zoom us"). */
export function normalizeAppName(name: string): string {
  return String(name ?? '')
    .toLowerCase()
    .trim()
    .replace(/\.app$/u, '')
    .replace(/^(?:the|my)\s+/u, '')
    .replace(/\s+app$/u, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const kept = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = kept;
    }
  }
  return row[b.length];
}

// How well an app's name answers what was asked: lower is closer, null is no match.
function matchRank(asked: string, app: string): number | null {
  if (app === asked) return 0;
  const squash = (s: string) => s.replace(/ /g, '');
  if (squash(app) === squash(asked)) return 1;
  const words = app.split(' ');
  // "zoom" for "zoom us", "teams" for "microsoft teams", "visual studio" for "visual studio code".
  if (app.startsWith(`${asked} `)) return 2;
  if (words.includes(asked) || app.endsWith(` ${asked}`) || app.includes(` ${asked} `)) return 3;
  if (asked.length >= 4 && app.startsWith(asked)) return 4;
  // A slip in how it was heard ("slak"): short names allow one edit, longer ones two.
  const allowed = asked.length >= 8 ? 2 : asked.length >= 4 ? 1 : 0;
  if (allowed && editDistance(squash(asked), squash(app)) <= allowed) return 5;
  return null;
}

export type AppMatch = { app: InstalledApp } | { ambiguous: InstalledApp[] } | { none: true };

/** The one installed app `asked` names, the closest ones when several tie, or none. */
export function matchApp(asked: string, apps: InstalledApp[]): AppMatch {
  const wanted = normalizeAppName(asked);
  if (!wanted) return { none: true };
  let best = Infinity;
  let picks: InstalledApp[] = [];
  for (const app of apps) {
    const ranks = [matchRank(wanted, normalizeAppName(app.name)), matchRank(wanted, normalizeAppName(spokenName(app)))]
      .filter((r): r is number => r !== null);
    const rank = ranks.length ? Math.min(...ranks) : null;
    if (rank === null || rank > best) continue;
    if (rank < best) { best = rank; picks = []; }
    picks.push(app);
  }
  if (!picks.length) return { none: true };
  if (picks.length === 1) return { app: picks[0] };
  return { ambiguous: picks };
}

// How a person names an app whose bundle is named otherwise.
const SPOKEN_NAMES: Record<string, string> = { 'zoom.us': 'Zoom' };
const spokenName = (app: InstalledApp) => SPOKEN_NAMES[app.name.toLowerCase()] || app.name;

const said = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

export async function openApp(name: unknown, deps: ComputerDeps): Promise<string> {
  if (deps.platform !== 'darwin') return NOT_ON_THIS_COMPUTER;
  const asked = said(name);
  if (!asked) return 'Which app? Ask the person for its name.';
  if (isOwnApp(asked, deps.ownNames)) return showCowork(deps);
  const match = matchApp(asked, await (deps.catalog ? deps.catalog.list() : installedApps(deps)));
  if ('none' in match) return `I couldn't find an app called ${asked} on this Mac.`;
  if ('ambiguous' in match) {
    return `More than one app matches ${asked}: ${match.ambiguous.slice(0, 5).map((a) => a.name).join(', ')}. Ask the person which one.`;
  }
  try {
    await deps.execFile('open', ['-a', match.app.path], { timeout: 15_000 });
  } catch {
    return `${spokenName(match.app)} didn't open.`;
  }
  return `Opened ${spokenName(match.app)}.`;
}

/** Runs one action; anything unknown or malformed gets a sentence, never a throw. */
export async function runComputerAction(action: unknown, args: unknown, deps: ComputerDeps): Promise<string> {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  if (action === 'open_app') return openApp(given.name, deps);
  if (action === 'show_cowork') return showCowork(deps);
  return `There is no action called ${String(action)}.`;
}

/** IPC.COMPUTER_ACTION, answered for the app's own main frame only. */
export function registerComputerActions(
  ipc: Pick<IpcMain, 'handle'>,
  window: () => { isDestroyed: () => boolean; webContents: WebContents } | null,
  deps: () => ComputerDeps,
): void {
  ipc.handle(IPC.COMPUTER_ACTION, async (event: IpcMainInvokeEvent, action: unknown, args: unknown) => {
    const win = window();
    const fromApp = !!win && !win.isDestroyed() && event.senderFrame !== null && event.senderFrame === win.webContents.mainFrame;
    if (!fromApp) throw new Error('refused');
    return runComputerAction(action, args, deps());
  });
}
