import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { IPC } from '../shared/ipc-channels';

// The voice call's actions on the person's own computer (ENG-5766): open an
// installed app, and start a Zoom call with one of their contacts. The voice
// operator offers them only to a desktop app on a Mac (the renderer lists them
// in `capabilities`, host.ts), and the renderer reaches them only through
// IPC.COMPUTER_ACTION, which answers the app's own main frame alone.
//
// - Nothing here runs a shell. `open` and `osascript` run through execFile,
//   and a name the person said is an argument, never part of a command or of
//   the AppleScript source (the script reads it from `argv`).
// - open_app opens only an app that is installed: the name is matched against
//   the .app bundles in /Applications, ~/Applications and /System/Applications
//   (and their Utilities folders), and the bundle's path is what `open -a` gets.
// - call_contact scripts Zoom's own UI through System Events, which needs the
//   Accessibility permission. It runs only with `confirmed: true` (the person
//   said yes on the call). COWORK_CALL_CONTACT_DRY_RUN=1 stops it just before
//   the click that starts the call, for testing without calling anyone.

export const COMPUTER_ACTIONS = ['open_app', 'call_contact'] as const;
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

export const NOT_ON_THIS_COMPUTER = 'That only works in the desktop app on a Mac.';
export const ASK_FIRST = 'Ask the person first, then call again with confirmed=true.';

export interface InstalledApp {
  name: string;
  path: string;
}

type ExecFile = (file: string, args: string[], options?: { timeout?: number }) => Promise<{ stdout: string; stderr: string }>;

export interface ComputerDeps {
  platform: NodeJS.Platform;
  home: string;
  // The .app bundle names in a folder ([] when it can't be read).
  listDir: (dir: string) => Promise<string[]>;
  execFile: ExecFile;
  // Whether this app may script other apps' UI (Accessibility).
  isTrusted: () => boolean;
  // The name of this app, as System Settings lists it.
  appName: string;
  dryRun: boolean;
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
    const rank = matchRank(wanted, normalizeAppName(app.name));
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
  const match = matchApp(asked, await installedApps(deps));
  if ('none' in match) return `There's no app called ${asked}.`;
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

// System Settings, at the Accessibility list.
export const ACCESSIBILITY_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

export function accessibilityHelp(appName: string): string {
  return `I need permission to use Zoom for you. Tell the person: open System Settings, then Privacy & Security, then Accessibility, `
    + `turn on ${appName}, and ask again. I've opened that page for them.`;
}

/* Opens a chat with the contact in Zoom (Cmd+K, "Jump to chat with someone"),
   then finds its call button: argv is {name, dryRun}. Prints one line:
   "found", "dry-run", "no-button", or "no-window". The contact's name is only
   ever typed as keystrokes, never run. */
export const ZOOM_CALL_SCRIPT = `
on findCallButton(theWindow)
  tell application "System Events"
    set wanted to {"video meeting", "start a meeting", "meet", "video call", "start video"}
    repeat with candidate in (every button of entire contents of theWindow)
      set label to ""
      try
        set label to (description of candidate as text) & " " & (name of candidate as text) & " " & (help of candidate as text)
      end try
      ignoring case
        repeat with w in wanted
          if label contains (w as text) then return candidate
        end repeat
      end ignoring
    end repeat
  end tell
  return missing value
end findCallButton

on run argv
  set contactName to item 1 of argv
  set dryRun to (item 2 of argv) is "1"
  tell application "zoom.us" to activate
  delay 1.5
  tell application "System Events"
    tell process "zoom.us"
      set frontmost to true
      if (count of windows) is 0 then return "no-window"
      keystroke "k" using command down
      delay 1
      keystroke contactName
      delay 2
      key code 36
      delay 2
      set callButton to my findCallButton(front window)
      if callButton is missing value then return "no-button"
      if dryRun then return "dry-run"
      click callButton
      return "found"
    end tell
  end tell
end run
`;

export async function callContact(args: { app?: unknown; name?: unknown; confirmed?: unknown }, deps: ComputerDeps): Promise<string> {
  if (deps.platform !== 'darwin') return NOT_ON_THIS_COMPUTER;
  if (args?.confirmed !== true) return ASK_FIRST;
  const app = said(args.app).toLowerCase() || 'zoom';
  if (app !== 'zoom') return `I can only start calls in Zoom for now, not ${said(args.app)}.`;
  const name = said(args.name);
  if (!name) return 'Who should I call? Ask the person for the name.';
  const match = matchApp('zoom.us', await installedApps(deps));
  if (!('app' in match)) return "Zoom isn't installed on this computer.";
  const askForAccess = async () => {
    try { await deps.execFile('open', [ACCESSIBILITY_SETTINGS], { timeout: 10_000 }); } catch { /* the words still say where */ }
    return accessibilityHelp(deps.appName);
  };
  if (!deps.isTrusted()) return askForAccess();
  let outcome: string;
  try {
    const { stdout } = await deps.execFile('osascript', ['-e', ZOOM_CALL_SCRIPT, name, deps.dryRun ? '1' : '0'], { timeout: 30_000 });
    outcome = stdout.trim();
  } catch (err) {
    // -1719/-25211: System Events was refused assistive access after all.
    const message = String((err as { stderr?: string; message?: string })?.stderr || (err as Error)?.message || '');
    if (/assistive|-25211|-1719/u.test(message)) return askForAccess();
    return `I couldn't use Zoom to call ${name}.`;
  }
  if (outcome === 'no-window') return 'Zoom is open but not signed in. Ask the person to sign in to Zoom, then try again.';
  if (outcome === 'no-button') return `I opened the chat with ${name} in Zoom, but couldn't find its call button. The person can start the call there.`;
  if (outcome === 'dry-run') return `Dry run: found ${name} in Zoom and stopped before starting the call.`;
  if (outcome === 'found') return `Calling ${name} on Zoom.`;
  return `I couldn't use Zoom to call ${name}.`;
}

/** Runs one action; anything unknown or malformed gets a sentence, never a throw. */
export async function runComputerAction(action: unknown, args: unknown, deps: ComputerDeps): Promise<string> {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  if (action === 'open_app') return openApp(given.name, deps);
  if (action === 'call_contact') return callContact(given, deps);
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
