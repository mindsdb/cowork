// A browser's tabs, for the voice call's computer tasks (ENG-5770): "go to
// my browser and find the tab with my email". The element table shows a
// window's tab strip at best (and a window with hundreds of tabs is cut);
// the browsers that can be scripted list every tab, with its address, and
// switch to one without a click. JavaScript for Automation through
// osascript (execFile, never a shell; the script and its arguments apart).
//
// - Chrome, Edge, Brave, Chromium and Chrome for Testing share Chrome's
//   dictionary; Safari and Arc have their own.
// - It never starts a browser: one that isn't running answers not_running.
// - Each browser needs the Automation permission once (System Settings ›
//   Privacy & Security › Automation); a denial answers `denied` with words
//   to tell the person. A browser listed once is `allowed`: the screen
//   context reads its tabs from then on (never asking for the permission
//   itself, mid-call, unasked).

export type TabFlavor = 'chrome' | 'safari' | 'arc';

/** The browsers whose tabs can be listed, by their installed .app names. */
export const TAB_BROWSERS: Readonly<Record<string, TabFlavor>> = {
  'Google Chrome': 'chrome',
  'Google Chrome Beta': 'chrome',
  'Google Chrome Dev': 'chrome',
  'Google Chrome Canary': 'chrome',
  'Google Chrome for Testing': 'chrome',
  Chromium: 'chrome',
  'Microsoft Edge': 'chrome',
  'Brave Browser': 'chrome',
  Safari: 'safari',
  'Safari Technology Preview': 'safari',
  Arc: 'arc',
};

// Browsers whose tabs aren't listed, by the names their windows go by (a Mac's app names, Windows' too).
const OTHER_BROWSERS = /^(?:firefox(?: developer edition| nightly)?|zen(?: browser)?|vivaldi|opera(?: gx)?|orion|duckduckgo|librewolf|waterfox|tor browser|google chrome.*|chrome|msedge|brave)$/i;

/** Whether `app` is a web browser, the person's "the browser" (ENG-5770 owner retest). */
export function isBrowserApp(app: string): boolean {
  const name = String(app || '').trim().replace(/\.(?:app|exe)$/i, '');
  return Boolean(name) && (browserFlavor(name) !== null || OTHER_BROWSERS.test(name));
}

/** Which dictionary `app` speaks, or null when its tabs can't be listed. */
export function browserFlavor(app: string): TabFlavor | null {
  const name = String(app || '').trim().replace(/\.app$/i, '');
  const key = Object.keys(TAB_BROWSERS).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? TAB_BROWSERS[key] : null;
}

export interface BrowserTab {
  /** 1-based, front window first. */
  window: number;
  /** 1-based, left to right. */
  tab: number;
  title: string;
  url: string;
  /** The window's shown tab. */
  active: boolean;
}

export const MAX_TABS = 200;
export const MAX_TITLE_CHARS = 120;
export const MAX_URL_CHARS = 300;
// The first call may wait for the person to answer the Automation prompt.
export const TABS_TIMEOUT_MS = 20_000;

/* argv: op ("list" | "switch"), the app's name, its flavor, and for a
   switch the window and tab (1-based). Answers one line of JSON. Lists ask
   each window for all its tabs' titles and addresses at once (one Apple
   event each, not one per tab). */
export const TABS_SCRIPT = `
function run(argv) {
  var op = argv[0], name = argv[1], flavor = argv[2];
  var app = Application(name);
  if (!app.running()) return JSON.stringify({ error: 'not_running' });
  var wins = app.windows;
  if (op === 'list') {
    var out = [];
    var count = wins.length;
    for (var w = 0; w < count && out.length < ${MAX_TABS}; w++) {
      var win = wins[w];
      var titles = flavor === 'safari' ? win.tabs.name() : win.tabs.title();
      var urls = win.tabs.url();
      var active = -1;
      try {
        if (flavor === 'safari') active = win.currentTab.index() - 1;
        else if (flavor === 'arc') { var id = win.activeTab.id(); active = win.tabs.id().indexOf(id); }
        else active = win.activeTabIndex() - 1;
      } catch (e) {}
      for (var t = 0; t < titles.length && out.length < ${MAX_TABS}; t++) {
        out.push({ window: w + 1, tab: t + 1, title: String(titles[t] || ''), url: String(urls[t] || ''), active: t === active });
      }
    }
    return JSON.stringify({ tabs: out });
  }
  if (op === 'switch') {
    var wi = Number(argv[3]), ti = Number(argv[4]);
    if (!(wi >= 1 && wi <= wins.length)) return JSON.stringify({ error: 'no_window' });
    var target = wins[wi - 1];
    if (!(ti >= 1 && ti <= target.tabs.length)) return JSON.stringify({ error: 'no_tab' });
    if (flavor === 'safari') target.currentTab = target.tabs[ti - 1];
    else if (flavor === 'arc') target.tabs[ti - 1].select();
    else target.activeTabIndex = ti;
    target.index = 1;
    app.activate();
    return JSON.stringify({ ok: true });
  }
  return JSON.stringify({ error: 'bad_op' });
}`;

export type RunFile = (file: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>;

export type TabsAnswer = { tabs: BrowserTab[] } | { error: string; denied?: boolean };
export type SwitchAnswer = { ok: true } | { error: string; denied?: boolean };

/** The words for a browser that refused (or never answered) the Automation permission. */
export const automationDenied = (app: string, appName: string) =>
  `${appName} isn't allowed to control ${app}. Tell the person: open System Settings, then Privacy & Security, then Automation, turn on ${app} under ${appName}, and ask again.`;

const clip = (text: unknown, max: number) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** One tab of the script's answer, clipped; null when it isn't one. */
export function tabOf(raw: unknown): BrowserTab | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Number.isInteger(r.window) || !Number.isInteger(r.tab) || (r.window as number) < 1 || (r.tab as number) < 1) return null;
  return { window: r.window as number, tab: r.tab as number, title: clip(r.title, MAX_TITLE_CHARS), url: clip(r.url, MAX_URL_CHARS), active: r.active === true };
}

/* An osascript failure in words: denied (-1743, or the prompt unanswered), not running (-600), or a plain failure. */
function failure(err: unknown, app: string, appName: string): { error: string; denied?: boolean } {
  const text = `${(err as { stderr?: string })?.stderr || ''} ${(err as Error)?.message || ''}`;
  if (/-1743|not authori[sz]ed|not allowed/i.test(text) || (err as { killed?: boolean })?.killed) return { error: automationDenied(app, appName), denied: true };
  if (/-600|-2700|isn.t running|can.t get application|application can.t be found/i.test(text)) return { error: `${app} isn't open.` };
  return { error: `I couldn't read ${app}'s tabs.` };
}

/** `run` is execFile, promisified; `appName` this app's own name, for the permission's words. */
export function createBrowserTabs({ run, appName }: { run: RunFile; appName: string }): BrowserTabs {
  // Browsers that answered once: the permission is there.
  const allowed = new Set<string>();

  type Failed = { error: string; denied?: boolean };
  async function call(app: string, args: string[]): Promise<{ answer: Record<string, unknown> } | Failed> {
    const flavor = browserFlavor(app);
    if (!flavor) return { error: `I can't list ${app}'s tabs.` };
    try {
      const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', TABS_SCRIPT, args[0], app, flavor, ...args.slice(1)], { timeout: TABS_TIMEOUT_MS });
      const answer = JSON.parse(String(stdout || '').trim() || '{}') as Record<string, unknown>;
      if (answer.error === 'not_running') return { error: `${app} isn't open.` };
      if (typeof answer.error === 'string') return { error: answer.error === 'no_tab' || answer.error === 'no_window' ? "That tab isn't open anymore." : `I couldn't use ${app}'s tabs.` };
      allowed.add(app.toLowerCase());
      return { answer };
    } catch (err) {
      const failed = failure(err, app, appName);
      if (failed.denied) allowed.delete(app.toLowerCase());
      return failed;
    }
  }

  return {
    /** Whether `app` is a browser whose tabs this can list. */
    handles: (app: string) => browserFlavor(app) !== null,
    /** Every tab of `app`, front window first. */
    async list(app: string): Promise<TabsAnswer> {
      const got = await call(app, ['list']);
      if ('error' in got) return got;
      const listed = got.answer.tabs;
      const tabs = Array.isArray(listed) ? listed.map(tabOf).filter((t): t is BrowserTab => t !== null) : [];
      return { tabs };
    },
    /** Shows tab `tab` of window `window` (1-based), and brings that window and the browser to the front. */
    async switchTo(app: string, window: number, tab: number): Promise<SwitchAnswer> {
      if (!Number.isInteger(window) || !Number.isInteger(tab) || window < 1 || tab < 1) return { error: "That tab isn't open anymore." };
      const got = await call(app, ['switch', String(window), String(tab)]);
      return 'error' in got ? got : { ok: true };
    },
    /** Whether `app` let its tabs be read this session (so reading them asks nothing). */
    allowed: (app: string) => allowed.has(String(app || '').toLowerCase()),
  };
}

/** A browser's tabs, listed and switched by the OS's own means: AppleScript
    on a Mac (createBrowserTabs), the tab strip through the helper on Windows
    (browser-tabs-win32.ts). computer-nav.ts uses either the same way. */
export interface BrowserTabs {
  /** Whether `app` is a browser whose tabs can be listed here. */
  handles(app: string): boolean;
  /** Every tab of `app`, front window first. */
  list(app: string): Promise<TabsAnswer>;
  /** Shows tab `tab` of window `window` (1-based), and brings that window and the browser to the front. */
  switchTo(app: string, window: number, tab: number): Promise<SwitchAnswer>;
  /** Whether `app` let its tabs be read this session (so reading them asks nothing). */
  allowed(app: string): boolean;
}

/** The screen context's tabs: the front window's titles, at most `most`, and which one shows. */
export function tabsSummary(tabs: BrowserTab[], most = 15): { titles: string[]; active: string } {
  const front = tabs.filter((t) => t.window === 1);
  return { titles: front.slice(0, most).map((t) => t.title), active: front.find((t) => t.active)?.title || '' };
}
