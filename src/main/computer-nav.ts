// The voice call's computer navigation (ENG-5770, experiment, macOS only):
// Electron main reads the front app's accessibility tree, cuts it to the
// controls worth acting on, acts on one through the accessibility API, and
// captures the front window as a small JPEG when a step is unclear (phase 2
// of ARCHITECTURE.md). The renderer runs the loop against POST /decide
// (lib/voice/computerNav.js).
//
// - Reading runs one JXA script through osascript (READ_TREE_SCRIPT): the
//   AXUIElement C API through the ObjC bridge, which is fast (one process
//   start, then in-process AX calls). Attribute names must go in as NSStrings
//   (`$('AXRole')`): a plain JS string is refused with kAXErrorIllegalArgument.
//   Container roles only give their children and a title; label attributes are
//   read for controls alone, and the walk stops at MAX_NODES / MAX_DEPTH.
// - Each control's address is its child-index path from the focused window.
//   Candidate ids ("c1"...) map to those paths for one step only: the next
//   step reads again. Acting goes through System Events (ACT_SCRIPT), which
//   walks the same path, checks the role is still the one read, then presses,
//   focuses and types, presses a key, or scrolls.
// - Nothing the person or the model said is ever part of a script: names,
//   paths and text go in as argv. execFile, never a shell.
// - Capturing a window needs Screen Recording, acting and reading need
//   Accessibility. Without them, the answer says how to grant them.
// - COWORK_COMPUTER_DRY_RUN=1: a click on a control whose label starts a call,
//   sends, buys, pays, deletes or posts stops before it, and says so.
// - The browser pane beside the chat (`app: "browser"`) is read and acted on
//   through the in-app browser's own page reading and steps (browser-sessions,
//   CDP underneath), with the page's element ids behind the candidate ids.
// - COWORK_VOICE_RECORD_DIR (unpackaged runs only): each step the executor
//   takes is appended to steps.jsonl there, for evals/voice_agent.

import type { PageSnapshot, StepRequest } from '../shared/browser-contract';

export const MAX_CANDIDATES = 25;
export const MAX_NODES = 600;
export const MAX_DEPTH = 14;
export const MAX_VALUE_CHARS = 80;
export const MAX_LABEL_CHARS = 120;

export interface RawNode {
  // Child indices from the focused window.
  path: number[];
  role: string;
  subrole?: string;
  title?: string;
  description?: string;
  value?: string;
  help?: string;
  placeholder?: string;
  enabled?: boolean;
  focused?: boolean;
  actions?: string[];
}

export interface TreeRead {
  app: string;
  pid: number;
  window_title: string;
  window_id: number | null;
  nodes: RawNode[];
  ms: number;
  truncated: boolean;
  error?: string;
}

export interface Candidate {
  id: string;
  role: string;
  label: string;
  value: string;
  enabled: boolean;
  focused: boolean;
  path: string;
}

// Roles a person acts on. AXStaticText and the like only label others.
const ACTIONABLE_ROLES = new Set([
  'AXButton', 'AXTextField', 'AXTextArea', 'AXSearchField', 'AXSecureTextField', 'AXCheckBox', 'AXRadioButton',
  'AXPopUpButton', 'AXMenuButton', 'AXMenuItem', 'AXMenuBarItem', 'AXLink', 'AXComboBox', 'AXSlider', 'AXIncrementor',
  'AXDisclosureTriangle', 'AXTab', 'AXCell', 'AXRow', 'AXSegmentedControl', 'AXColorWell', 'AXDockItem',
]);
const TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXSecureTextField']);
// Containers whose title names where a control is ("Sidebar > Favorites").
const PATH_ROLES = new Set(['AXWindow', 'AXSheet', 'AXDialog', 'AXGroup', 'AXTabGroup', 'AXToolbar', 'AXSplitGroup', 'AXScrollArea', 'AXOutline', 'AXList', 'AXTable', 'AXBrowser', 'AXWebArea']);

const clip = (text: unknown, max: number) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

export function labelOf(node: RawNode): string {
  return clip(node.title || node.description || node.help || node.placeholder || '', MAX_LABEL_CHARS);
}

export function isActionable(node: RawNode): boolean {
  if (ACTIONABLE_ROLES.has(node.role)) return true;
  return (node.actions || []).includes('AXPress');
}

const key = (path: number[]) => path.join('.');

/* Where a control sits: the titles of the containers above it, outermost first. */
function pathLabel(node: RawNode, byPath: Map<string, RawNode>): string {
  const names: string[] = [];
  for (let i = 1; i < node.path.length; i += 1) {
    const up = byPath.get(key(node.path.slice(0, i)));
    if (!up || !PATH_ROLES.has(up.role)) continue;
    const name = labelOf(up);
    if (name) names.push(name);
  }
  return names.slice(-3).join(' > ');
}

function score(node: RawNode): number {
  let s = 0;
  if (node.focused) s += 50;
  if (node.enabled !== false) s += 20;
  if (TEXT_ROLES.has(node.role)) s += 15;
  if (labelOf(node)) s += 25;
  if (node.role === 'AXButton' || node.role === 'AXLink') s += 5;
  // Deeper controls are more often rows of a long list.
  s -= Math.min(node.path.length, 20);
  return s;
}

/**
 * The controls worth offering, at most `max`, in reading order, with ids
 * "c1"... for this step. Unlabelled controls go unless they take text (a
 * search field with no label is still where to type). Controls that read
 * the same (role, label, value and place) are offered once. `ids` maps each
 * id back to the control's path.
 */
export function cutCandidates(nodes: RawNode[], max = MAX_CANDIDATES): { candidates: Candidate[]; ids: Map<string, RawNode> } {
  const byPath = new Map(nodes.map((n) => [key(n.path), n]));
  const seen = new Set<string>();
  const kept: { node: RawNode; order: number; score: number; path: string }[] = [];
  nodes.forEach((node, order) => {
    if (!isActionable(node)) return;
    const label = labelOf(node);
    if (!label && !TEXT_ROLES.has(node.role)) return;
    const where = pathLabel(node, byPath);
    const same = `${node.role}|${label}|${clip(node.value, MAX_VALUE_CHARS)}|${where}`;
    if (seen.has(same)) return;
    seen.add(same);
    kept.push({ node, order, score: score(node), path: where });
  });
  const best = kept.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, max).sort((a, b) => a.order - b.order);
  const ids = new Map<string, RawNode>();
  const candidates = best.map(({ node, path }, i) => {
    const id = `c${i + 1}`;
    ids.set(id, node);
    return {
      id,
      role: node.role,
      label: labelOf(node),
      value: node.role === 'AXSecureTextField' ? '' : clip(node.value, MAX_VALUE_CHARS),
      enabled: node.enabled !== false,
      focused: node.focused === true,
      path,
    };
  });
  return { candidates, ids };
}

// What a click must not do unasked, and never in a dry run.
const RISKY = /\b(call|calls|calling|dial|meet|meeting|join|start|video|phone|send|sends|sending|submit|post|publish|share|buy|purchase|order|checkout|pay|payment|delete|remove|erase|trash)\b/i;

export function isRisky(text: string): boolean {
  return RISKY.test(String(text ?? ''));
}

/* Size for a captured frame: longest side at most `maxSide`, each side at
   least `minSide`, aspect kept. A frame so long and thin that both can't hold
   keeps the longest side within `maxSide`. */
export function frameSize(width: number, height: number, { maxSide = 768, minSide = 280 } = {}): { width: number; height: number } {
  if (!(width > 0 && height > 0)) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  const shortest = Math.min(width, height);
  let scale = Math.min(1, maxSide / longest);
  if (shortest * scale < minSide) scale = Math.min(maxSide / longest, minSide / shortest);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const READ_TREE_SCRIPT = `
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
function run(argv) {
  const t0 = Date.now();
  const wanted = String(argv[0] || '').toLowerCase();
  const maxNodes = Number(argv[1] || ${MAX_NODES});
  const maxDepth = Number(argv[2] || ${MAX_DEPTH});
  const ws = $.NSWorkspace.sharedWorkspace;
  let app = null;
  if (wanted) {
    const apps = ws.runningApplications;
    const n = Number(apps.count);
    for (let i = 0; i < n; i += 1) {
      const a = apps.objectAtIndex(i);
      const name = String(ObjC.unwrap(a.localizedName) || '').toLowerCase();
      const bid = String(ObjC.unwrap(a.bundleIdentifier) || '').toLowerCase();
      if (name === wanted || bid === wanted || name.startsWith(wanted + ' ') || name.startsWith(wanted + '.')) { app = a; break; }
    }
  } else {
    app = ws.frontmostApplication;
  }
  if (!app) return JSON.stringify({ error: 'no-app' });
  const pid = Number(app.processIdentifier);
  const appName = String(ObjC.unwrap(app.localizedName) || '');
  if (!$.AXIsProcessTrusted()) return JSON.stringify({ error: 'not-trusted', app: appName, pid });
  const get = (el, name) => {
    const ref = Ref();
    const err = $.AXUIElementCopyAttributeValue(el, $(name), ref);
    return err === 0 ? ref[0] : undefined;
  };
  const val = (raw) => {
    if (raw === undefined || raw === null) return undefined;
    try { return ObjC.deepUnwrap(ObjC.castRefToObject(raw)); } catch (e) { return undefined; }
  };
  const text = (el, name) => { const v = val(get(el, name)); return (typeof v === 'string' || typeof v === 'number') ? String(v) : undefined; };
  // A row or a cell (or an unnamed button) is often named only by the text inside it.
  const innerText = (el, depth) => {
    const kids = get(el, 'AXChildren');
    if (!kids) return undefined;
    const arr = ObjC.castRefToObject(kids);
    const n = Math.min(Number(arr.count), 6);
    for (let i = 0; i < n; i += 1) {
      const kid = arr.objectAtIndex(i);
      const role = text(kid, 'AXRole');
      if (role === 'AXStaticText') { const v = text(kid, 'AXValue') || text(kid, 'AXTitle'); if (v) return v; }
      if (role === 'AXImage') { const d = text(kid, 'AXDescription'); if (d) return d; }
      if (depth > 0) { const v = innerText(kid, depth - 1); if (v) return v; }
    }
    return undefined;
  };
  const root = $.AXUIElementCreateApplication(pid);
  const win = get(root, 'AXFocusedWindow') || (() => {
    const all = get(root, 'AXWindows');
    if (!all) return undefined;
    const arr = ObjC.castRefToObject(all);
    return Number(arr.count) ? arr.objectAtIndex(0) : undefined;
  })();
  if (!win) return JSON.stringify({ error: 'no-window', app: appName, pid });
  const CONTROLS = ${JSON.stringify([...ACTIONABLE_ROLES])};
  const nodes = [];
  let truncated = false;
  const queue = [{ el: win, path: [] }];
  while (queue.length) {
    const { el, path } = queue.shift();
    if (nodes.length >= maxNodes) { truncated = true; break; }
    const role = text(el, 'AXRole') || '';
    const node = { path, role };
    const control = CONTROLS.indexOf(role) >= 0;
    node.title = text(el, 'AXTitle');
    if (control) {
      node.subrole = text(el, 'AXSubrole');
      node.description = text(el, 'AXDescription');
      node.value = text(el, 'AXValue');
      node.help = text(el, 'AXHelp');
      node.placeholder = text(el, 'AXPlaceholderValue');
      node.enabled = val(get(el, 'AXEnabled')) !== false;
      node.focused = val(get(el, 'AXFocused')) === true;
      if (!node.title && !node.description && !node.help) node.description = innerText(el, 2);
    } else if (!node.title) {
      node.description = text(el, 'AXDescription');
    }
    nodes.push(node);
    if (path.length >= maxDepth || control) continue;
    const kids = get(el, 'AXChildren');
    if (!kids) continue;
    const arr = ObjC.castRefToObject(kids);
    const n = Number(arr.count);
    for (let i = 0; i < n; i += 1) queue.push({ el: arr.objectAtIndex(i), path: path.concat([i]) });
  }
  let windowId = null;
  try {
    const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0));
    const n = Number(list.count);
    for (let i = 0; i < n; i += 1) {
      const w = ObjC.deepUnwrap(list.objectAtIndex(i));
      if (w.kCGWindowOwnerPID === pid && w.kCGWindowLayer === 0 && w.kCGWindowBounds && w.kCGWindowBounds.Height > 60) { windowId = w.kCGWindowNumber; break; }
    }
  } catch (e) { windowId = null; }
  return JSON.stringify({ app: appName, pid, window_title: text(win, 'AXTitle') || '', window_id: windowId, nodes, truncated, ms: Date.now() - t0 });
}
`;

// System Events' key codes for the keys /voice/step may ask for.
export const KEY_CODES: Record<string, number> = { return: 36, escape: 53, tab: 48, down: 125, up: 126 };

export const ACT_SCRIPT = `
function run(argv) {
  const pid = Number(argv[0]);
  const path = JSON.parse(argv[1] || '[]');
  const role = argv[2] || '';
  const op = argv[3];
  const text = argv[4] || '';
  const keyCode = Number(argv[5] || 0);
  const se = Application('System Events');
  const procs = se.processes.whose({ unixId: pid });
  if (!procs.length) return JSON.stringify({ error: 'gone' });
  const proc = procs[0];
  proc.frontmost = true;
  if (op === 'key') { se.keyCode(keyCode); return JSON.stringify({ ok: true }); }
  let el = proc.attributes.byName('AXFocusedWindow').value();
  for (const i of path) el = el.uiElements[i];
  if (role && el.role() !== role) return JSON.stringify({ error: 'changed' });
  if (op === 'press') {
    el.actions.byName('AXPress').perform();
  } else if (op === 'type') {
    try { el.focused = true; } catch (e) { el.actions.byName('AXPress').perform(); }
    delay(0.15);
    se.keystroke(text);
  } else if (op === 'scroll') {
    try { el.actions.byName('AXScrollDownByPage').perform(); } catch (e) { se.keyCode(121); }
  } else {
    return JSON.stringify({ error: 'bad-op' });
  }
  return JSON.stringify({ ok: true });
}
`;

type ExecFile = (file: string, args: string[], options?: { timeout?: number; maxBuffer?: number }) => Promise<{ stdout: string; stderr: string }>;

/** The browser pane's page, read and acted on the way the agent's browser steps are (browser-sessions.ts). */
export interface PaneDriver {
  page: (maxText: number) => Promise<PageSnapshot>;
  act: (request: StepRequest) => Promise<unknown>;
}

export interface NavDeps {
  platform: NodeJS.Platform;
  execFile: ExecFile;
  isTrusted: () => boolean;
  // 'granted' | 'denied' | 'not-determined' | ...
  screenAccess: () => string;
  // An image file to a JPEG at `size`, base64 without a prefix.
  downscale: (file: string, size: (w: number, h: number) => { width: number; height: number }, quality: number) => Promise<{ base64: string; width: number; height: number }>;
  tempFile: () => string;
  removeFile: (file: string) => Promise<void>;
  pane: () => PaneDriver | null;
  // Appends one line to the step recording, when recording is on (dev only).
  record: ((line: string) => Promise<void>) | null;
  appName: string;
  dryRun: boolean;
  now: () => number;
}

export const ACCESSIBILITY_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
export const SCREEN_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

export const needsAccessibility = (appName: string) => `I need permission to use other apps for you. Tell the person: open System Settings, then Privacy & Security, then Accessibility, turn on ${appName}, and ask again. I've opened that page for them.`;
export const needsScreen = (appName: string) => `I need permission to see the screen. Tell the person: open System Settings, then Privacy & Security, then Screen & System Audio Recording, turn on ${appName}, then quit and reopen it. I've opened that page for them.`;

// A frame for a decision model (ARCHITECTURE.md section 5): JPEG, longest side <= 768.
export const FRAME_MAX_SIDE = 768;
export const FRAME_MIN_SIDE = 280;
export const FRAME_QUALITY = 60;

export interface Observation {
  source: 'app' | 'pane';
  app: string;
  pid: number | null;
  window_title: string;
  window_id: number | null;
  candidates: Candidate[];
  read_ms: number;
  node_count: number;
}

// The page's elements as candidates: one per element, id cN -> element id.
const PANE_ROLES: Record<string, string> = {
  button: 'AXButton', link: 'AXLink', textbox: 'AXTextField', searchbox: 'AXSearchField', combobox: 'AXComboBox',
  checkbox: 'AXCheckBox', radio: 'AXRadioButton', tab: 'AXTab', menuitem: 'AXMenuItem', option: 'AXMenuItem', switch: 'AXCheckBox',
};
export function paneCandidates(page: PageSnapshot, max = MAX_CANDIDATES): { candidates: Candidate[]; ids: Map<string, number> } {
  const ids = new Map<string, number>();
  const visible = (page.elements || []).filter((e) => !e.offscreen && (e.name || /text|search|combo/.test(e.role)));
  const kept = [...visible.filter((e) => !e.disabled), ...visible.filter((e) => e.disabled)].slice(0, max);
  const order = new Map(visible.map((e, i) => [e, i]));
  kept.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  const candidates = kept.map((e, i) => {
    const id = `c${i + 1}`;
    ids.set(id, e.id);
    return {
      id,
      role: PANE_ROLES[e.role] || `web ${e.role}`,
      label: clip(e.name, MAX_LABEL_CHARS),
      value: e.value_hidden ? '' : clip(e.value, MAX_VALUE_CHARS),
      enabled: !e.disabled,
      focused: false,
      path: clip(page.title, 60),
    };
  });
  return { candidates, ids };
}

const PANE_KEYS: Record<string, string> = { return: 'Enter', escape: 'Escape', tab: 'Tab', down: 'ArrowDown', up: 'ArrowUp' };

type Act = { action: string; target?: string; text?: string; key?: string; direction?: string; confirmed?: boolean };
type ActAnswer = { ok?: boolean; error?: string; dryRun?: boolean; label?: string; ask?: string };

/** One navigation session: the last read's ids, so an act names "c3" and main knows where it is. */
export function createComputerNav(deps: NavDeps) {
  let last:
    | { source: 'app'; pid: number; window_id: number | null; ids: Map<string, RawNode>; labels: Map<string, string> }
    | { source: 'pane'; ids: Map<string, number>; labels: Map<string, string> }
    | null = null;
  const open = async (where: string) => {
    try { await deps.execFile('open', [where], { timeout: 10_000 }); } catch { /* the words say where */ }
  };
  const notMac = { error: 'That only works in the desktop app on a Mac.' };

  async function readPane(): Promise<{ observation?: Observation; error?: string }> {
    const pane = deps.pane();
    if (!pane) return { error: "The browser isn't open beside the chat." };
    const started = deps.now();
    let page: PageSnapshot;
    try { page = await pane.page(2000); } catch { return { error: "I couldn't read the page in the browser." }; }
    const { candidates, ids } = paneCandidates(page);
    last = { source: 'pane', ids, labels: new Map(candidates.map((c) => [c.id, c.label])) };
    return {
      observation: {
        source: 'pane', app: 'Browser', pid: null, window_title: page.title || page.url, window_id: null,
        candidates, read_ms: deps.now() - started, node_count: (page.elements || []).length,
      },
    };
  }

  /** `app`: an app's name, "" for the front app, "browser" for the browser pane. */
  async function read(app = ''): Promise<{ observation?: Observation; error?: string }> {
    if (app.toLowerCase() === 'browser') return readPane();
    if (deps.platform !== 'darwin') return notMac;
    if (!deps.isTrusted()) { await open(ACCESSIBILITY_PANE); return { error: needsAccessibility(deps.appName) }; }
    const started = deps.now();
    let raw: TreeRead;
    try {
      const { stdout } = await deps.execFile('osascript', ['-l', 'JavaScript', '-e', READ_TREE_SCRIPT, String(app || ''), String(MAX_NODES), String(MAX_DEPTH)], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
      raw = JSON.parse(stdout);
    } catch {
      return { error: "I couldn't read the app's window." };
    }
    if (raw.error === 'not-trusted') { await open(ACCESSIBILITY_PANE); return { error: needsAccessibility(deps.appName) }; }
    if (raw.error === 'no-app') return { error: `${app || 'That app'} isn't open.` };
    if (raw.error === 'no-window') return { error: `${raw.app || app} has no window open.` };
    if (raw.error) return { error: "I couldn't read the app's window." };
    const { candidates, ids } = cutCandidates(raw.nodes || []);
    last = { source: 'app', pid: raw.pid, window_id: raw.window_id ?? null, ids, labels: new Map(candidates.map((c) => [c.id, c.label])) };
    return {
      observation: {
        source: 'app', app: raw.app, pid: raw.pid, window_title: raw.window_title || '', window_id: raw.window_id ?? null,
        candidates, read_ms: deps.now() - started, node_count: (raw.nodes || []).length,
      },
    };
  }

  /* A click on a control that calls, sends, buys, pays, deletes or posts is
     refused unless `confirmed`, and always in a dry run. */
  function guard(label: string, action: string, confirmed: boolean): ActAnswer | null {
    if (action !== 'click' || !isRisky(label)) return null;
    if (deps.dryRun) return { dryRun: true, label };
    if (!confirmed) return { ask: label, label };
    return null;
  }

  async function actPane(given: Act, ids: Map<string, number>, labels: Map<string, string>): Promise<ActAnswer> {
    const pane = deps.pane();
    if (!pane) return { error: "The browser isn't open beside the chat." };
    const element = given.target ? ids.get(given.target) : undefined;
    const label = (given.target && labels.get(given.target)) || String(given.key || '');
    let step: StepRequest['step'];
    if (given.action === 'press_key') {
      const key = PANE_KEYS[String(given.key)];
      if (!key) return { error: `There is no key called ${given.key}.` };
      step = { action: 'press', key };
    } else {
      if (!element) return { error: `There is no control ${given.target}.` };
      const stop = guard(label, given.action, given.confirmed === true);
      if (stop) return stop;
      if (given.action === 'click') step = { action: 'click', target: { element }, button: 'left', clicks: 1 };
      else if (given.action === 'type') step = { action: 'type', element, text: String(given.text || ''), clear: true, submit: false };
      else if (given.action === 'scroll') step = { action: 'scroll', direction: given.direction === 'up' ? 'up' : 'down', amount: 600, element };
      else return { error: `There is no action ${given.action}.` };
    }
    try {
      await pane.act({ step, coords: 'page', includePage: false });
      return { ok: true, label };
    } catch {
      return { error: "That didn't work in the browser.", label };
    }
  }

  async function act(given: Act): Promise<ActAnswer> {
    if (!last) return { error: 'Nothing has been read yet.' };
    if (last.source === 'pane') return actPane(given, last.ids, last.labels);
    if (deps.platform !== 'darwin') return notMac;
    let args: string[];
    let label: string;
    if (given.action === 'press_key') {
      const code = KEY_CODES[String(given.key)];
      if (!code) return { error: `There is no key called ${given.key}.` };
      args = [String(last.pid), '[]', '', 'key', '', String(code)];
      label = String(given.key);
    } else {
      const node = given.target ? last.ids.get(given.target) : undefined;
      if (!node) return { error: `There is no control ${given.target}.` };
      label = labelOf(node) || node.role;
      const stop = guard(label, given.action, given.confirmed === true);
      if (stop) return stop;
      const op = { click: 'press', type: 'type', scroll: 'scroll' }[given.action as 'click' | 'type' | 'scroll'];
      if (!op) return { error: `There is no action ${given.action}.` };
      args = [String(last.pid), JSON.stringify(node.path), node.role, op, op === 'type' ? String(given.text || '') : '', ''];
    }
    try {
      const { stdout } = await deps.execFile('osascript', ['-l', 'JavaScript', '-e', ACT_SCRIPT, ...args], { timeout: 10_000 });
      const out = JSON.parse(stdout);
      if (out.error === 'changed') return { error: 'The window changed before I could act.', label };
      if (out.error) return { error: "That didn't work.", label };
      return { ok: true, label };
    } catch (err) {
      const message = String((err as { stderr?: string })?.stderr || (err as Error)?.message || '');
      if (/assistive|-25211|-1719/u.test(message)) { await open(ACCESSIBILITY_PANE); return { error: needsAccessibility(deps.appName) }; }
      return { error: "That didn't work.", label };
    }
  }

  /** The last read app's front window as a JPEG (phase 2: frames only when unclear). */
  async function capture(): Promise<{ frame?: string; width?: number; height?: number; bytes?: number; error?: string }> {
    if (deps.platform !== 'darwin') return notMac;
    if (!last || last.source !== 'app' || !last.window_id) return { error: "I couldn't find the window to look at." };
    if (deps.screenAccess() !== 'granted') { await open(SCREEN_PANE); return { error: needsScreen(deps.appName) }; }
    const file = deps.tempFile();
    try {
      await deps.execFile('screencapture', ['-x', '-o', '-t', 'png', '-l', String(Math.trunc(last.window_id)), file], { timeout: 10_000 });
      const shot = await deps.downscale(file, (w, h) => frameSize(w, h, { maxSide: FRAME_MAX_SIDE, minSide: FRAME_MIN_SIDE }), FRAME_QUALITY);
      return { frame: shot.base64, width: shot.width, height: shot.height, bytes: Math.floor((shot.base64.length * 3) / 4) };
    } catch {
      return { error: "I couldn't capture the window." };
    } finally {
      await deps.removeFile(file).catch(() => {});
    }
  }

  /** Appends one step to the recording (evals/voice_agent step set), when recording is on. */
  async function record(step: unknown): Promise<{ ok?: boolean; error?: string }> {
    if (!deps.record) return { error: 'Recording is off.' };
    try {
      await deps.record(`${JSON.stringify(step)}\n`);
      return { ok: true };
    } catch {
      return { error: "I couldn't write the recording." };
    }
  }

  return { read, act, capture, record };
}

/** IPC.COMPUTER_NAV: `op` read | act | capture | record, for the app's own main frame only. */
export function registerComputerNav(
  ipc: { handle: (channel: string, fn: (event: { senderFrame: unknown }, ...args: unknown[]) => unknown) => void },
  channel: string,
  window: () => { isDestroyed: () => boolean; webContents: { mainFrame: unknown } } | null,
  nav: ReturnType<typeof createComputerNav>,
): void {
  ipc.handle(channel, async (event, op: unknown, args: unknown) => {
    const win = window();
    const fromApp = !!win && !win.isDestroyed() && event.senderFrame !== null && event.senderFrame === win.webContents.mainFrame;
    if (!fromApp) throw new Error('refused');
    const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    if (op === 'read') return nav.read(typeof given.app === 'string' ? given.app : '');
    if (op === 'act') {
      return nav.act({
        action: String(given.action || ''),
        target: typeof given.target === 'string' ? given.target : undefined,
        text: typeof given.text === 'string' ? given.text : '',
        key: typeof given.key === 'string' ? given.key : undefined,
        direction: typeof given.direction === 'string' ? given.direction : undefined,
        confirmed: given.confirmed === true,
      });
    }
    if (op === 'capture') return nav.capture();
    if (op === 'record') return nav.record(given.step);
    return { error: `There is no operation ${String(op)}.` };
  });
}
