import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { ComputerPlatform } from './computer-platform';
import { harnessAllowsApp } from './harness-guard';

// The voice call's actions on the person's own computer (ENG-5766): open an
// installed app, and bring this app's own window to the front (show_cowork:
// "open Cowork", "show me what you did", "go back to the app"). The voice operator offers it only to a desktop app on a Mac
// or a PC (the renderer lists it in `capabilities`, host.ts), and the renderer reaches
// it only through IPC.COMPUTER_ACTION, which answers the app's own main frame
// alone. Anything more (starting a Zoom call, ENG-5770) goes through the
// accessibility-tree loop in computer-nav.ts.
//
// - The installed apps and how one opens are the OS's (ComputerPlatform,
//   computer-platform.ts): a Mac's app folders and `open -a`, Windows' Start
//   menu. The matching here is shared. Nothing runs a shell.
// - open_app opens only an app that is installed: the name is matched against
//   the catalog, and the matched app is what the OS opens.
// - This app itself is never opened that way, nor acted on through the
//   helper: open_app with one of its names ("Cowork", "MindsHub Cowork", the
//   running app's own name, "Electron" in a dev run) shows and focuses its
//   main window, as show_cowork does.

export const COMPUTER_ACTIONS = ['open_app', 'show_cowork'] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

export const NOT_ON_THIS_COMPUTER = 'That only works in the desktop app on a Mac or a PC.';

export interface InstalledApp {
  name: string;
  path: string;
  /** What the helper knows the running app by: a Mac's bundle id, where Spotlight knows it
      ("us.zoom.xos"); on Windows the lowercased exe name, where the Start menu entry is one
      ("notepad++.exe"). Missing: the app is read by its name. */
  bundle?: string;
}

export interface ComputerDeps {
  /** This OS's computer pieces (computer-platform.ts): its apps and how one opens. Null where there are none. */
  platform: ComputerPlatform | null;
  // Shows and focuses this app's main window (show, focus, app.focus({steal})); the name it goes by.
  showApp?: () => void;
  appName?: string;
  // The names this app answers to: its product name, the running process's name.
  ownNames?: string[];
  // The cached installed apps (createAppCatalog); without it, the OS lists them each time.
  catalog?: { list: () => Promise<InstalledApp[]> };
  // Notes where the person is before an app opens over it, for "go back" (computer-nav's focus history).
  beforeOpen?: () => unknown;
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

// How often the installed apps are read again.
export const APP_CATALOG_MS = 10 * 60_000;

/**
 * The installed apps, read at start and every APP_CATALOG_MS through the OS's
 * own listing (ComputerPlatform.readApps). Without a platform, none.
 */
export function createAppCatalog(platform: Pick<ComputerPlatform, 'readApps'> | null, now: () => number = Date.now) {
  let apps: InstalledApp[] = [];
  let at = -Infinity;
  let reading: Promise<InstalledApp[]> | null = null;
  async function refresh(): Promise<InstalledApp[]> {
    if (!platform) return [];
    reading ??= platform.readApps().then((list) => { apps = list; at = now(); return list; }).finally(() => { reading = null; });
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
export function resolveApp(asked: string, apps: InstalledApp[], options: AppMatchOptions = {}): { app: { name: string; bundle: string } } | { ambiguous: string[] } | { none: true } {
  const match = matchApp(asked, apps, options);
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

const WHOLE_WORD = 3;

// How well an app's name answers what was asked: lower is closer, null is no match.
function matchRank(asked: string, app: string): number | null {
  if (app === asked) return 0;
  const squash = (s: string) => s.replace(/ /g, '');
  if (squash(app) === squash(asked)) return 1;
  const words = app.split(' ');
  // "zoom" for "zoom us", "teams" for "microsoft teams", "visual studio" for "visual studio code".
  if (app.startsWith(`${asked} `)) return 2;
  if (words.includes(asked) || app.endsWith(` ${asked}`) || app.includes(` ${asked} `)) return WHOLE_WORD;
  if (asked.length >= 4 && app.startsWith(asked)) return 4;
  // A slip in how it was heard ("slak"): short names allow one edit, longer ones two.
  const allowed = asked.length >= 8 ? 2 : asked.length >= 4 ? 1 : 0;
  if (allowed && editDistance(squash(asked), squash(app)) <= allowed) return 5;
  return null;
}

export type AppMatch = { app: InstalledApp } | { ambiguous: InstalledApp[] } | { none: true };

/** Whether the app the helper read (its name or bundle) is the one asked for: the same id, or a
    name that matches closely (exactly, ignoring spaces, by its first words or a whole word:
    "Word" is the running "Microsoft Word"). Never by a prefix or a slip in hearing. */
export function namesSameApp(asked: string, app: string, bundle = ''): boolean {
  const wanted = asked.trim().toLowerCase();
  if (!wanted) return true;
  if (wanted === app.trim().toLowerCase() || wanted === bundle.trim().toLowerCase()) return true;
  const rank = matchRank(normalizeAppName(asked), normalizeAppName(app));
  return rank !== null && rank <= WHOLE_WORD;
}

/** How an OS's app list is matched beyond the shared ranking (ComputerPlatform.appMatch). */
export interface AppMatchOptions {
  /** An uninstaller, help or docs entry ranks below every app, unless it is what was asked for. */
  preferApps?: boolean;
  /** Of names that tie, the shortest wins when it starts each of the others
      ("Microsoft Edge" over "Microsoft Edge Dev"); other ties stay ambiguous. */
  shorterWins?: boolean;
  /** A name that matches nothing is tried once more without a leading vendor word
      ("Microsoft Word" for the Start menu's "Word"). */
  dropVendor?: boolean;
}

const VENDOR = /^(?:microsoft|google|adobe|apple)\s+(?=\S)/u;

// Start menu entries that aren't the app itself.
const NOT_AN_APP = /\b(?:uninstall|help|documentation|docs|readme|manuals?|release notes)\b/u;
const BELOW_EVERY_APP = 100;

/** The one installed app `asked` names, the closest ones when several tie, or none. */
export function matchApp(asked: string, apps: InstalledApp[], options: AppMatchOptions = {}): AppMatch {
  const match = matchOnce(asked, apps, options);
  if (!('none' in match) || !options.dropVendor) return match;
  const unbranded = normalizeAppName(asked).replace(VENDOR, '');
  return unbranded === normalizeAppName(asked) ? match : matchOnce(unbranded, apps, options);
}

function matchOnce(asked: string, apps: InstalledApp[], options: AppMatchOptions): AppMatch {
  const wanted = normalizeAppName(asked);
  if (!wanted) return { none: true };
  const askedForDocs = NOT_AN_APP.test(wanted);
  let best = Infinity;
  let picks: InstalledApp[] = [];
  for (const app of apps) {
    const ranks = [matchRank(wanted, normalizeAppName(app.name)), matchRank(wanted, normalizeAppName(spokenName(app)))]
      .filter((r): r is number => r !== null);
    let rank = ranks.length ? Math.min(...ranks) : null;
    if (rank !== null && options.preferApps && !askedForDocs && NOT_AN_APP.test(normalizeAppName(app.name))) rank += BELOW_EVERY_APP;
    if (rank === null || rank > best) continue;
    if (rank < best) { best = rank; picks = []; }
    picks.push(app);
  }
  if (!picks.length) return { none: true };
  if (picks.length === 1) return { app: picks[0] };
  if (options.shorterWins) {
    // "Notepad++" and "Notepad" read alike once punctuation is off: the one spelled as asked wins.
    const spelled = picks.filter((app) => app.name.toLowerCase() === asked.trim().toLowerCase());
    if (spelled.length === 1) return { app: spelled[0] };
    const shortest = [...picks].sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
    const first = normalizeAppName(shortest[0].name);
    const startsEach = shortest.slice(1).every((app) => {
      const other = normalizeAppName(app.name);
      return app.name.length > shortest[0].name.length && (other === first || other.startsWith(`${first} `));
    });
    if (startsEach) return { app: shortest[0] };
    return { ambiguous: shortest };
  }
  return { ambiguous: picks };
}

// How a person names an app whose bundle is named otherwise.
const SPOKEN_NAMES: Record<string, string> = { 'zoom.us': 'Zoom' };
const spokenName = (app: InstalledApp) => SPOKEN_NAMES[app.name.toLowerCase()] || app.name;

const said = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);

export async function openApp(name: unknown, deps: ComputerDeps): Promise<string> {
  const platform = deps.platform;
  if (!platform) return NOT_ON_THIS_COMPUTER;
  const asked = said(name);
  if (!asked) return 'Which app? Ask the person for its name.';
  if (isOwnApp(asked, deps.ownNames)) return showCowork(deps);
  const match = matchApp(asked, await (deps.catalog ? deps.catalog.list() : platform.readApps()), platform.appMatch);
  if ('none' in match) return `I couldn't find an app called ${asked} on this ${platform.noun}.`;
  if ('ambiguous' in match) {
    return `More than one app matches ${asked}: ${match.ambiguous.slice(0, 5).map((a) => a.name).join(', ')}. Ask the person which one.`;
  }
  // Live-eval harness only (COWORK_HARNESS_ALLOW_PIDS; unset in every install): never a copy of the person's apps.
  if (!(await harnessAllowsApp(match.app.name))) return `${spokenName(match.app)} isn't an app the test harness started.`;
  try {
    await deps.beforeOpen?.();
  } catch { /* "go back" only loses this place */ }
  try {
    await platform.launchApp(match.app);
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
