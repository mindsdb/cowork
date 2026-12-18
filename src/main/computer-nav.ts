// The voice call's computer navigation (ENG-5770, experiment, macOS only):
// Electron main reads the front app's accessibility tree, cuts it to the
// controls worth acting on, acts on one through the accessibility API, and
// captures that app's window (or the page beside the chat) as a small JPEG
// when a step is unclear (phase 2 of ARCHITECTURE.md). The renderer runs the
// loop against POST /decide (lib/voice/computerNav.js).
//
// - Reading runs one JXA script through osascript (READ_TREE_SCRIPT): the
//   AXUIElement C API through the ObjC bridge, which is fast (one process
//   start, then in-process AX calls). Attribute names must go in as NSStrings
//   (`$('AXRole')`): a plain JS string is refused with kAXErrorIllegalArgument.
//   Container roles only give their children and a title; label attributes are
//   read for controls alone, and the walk stops at MAX_NODES / MAX_DEPTH.
// - Each control's address is its child-index path from the focused window.
//   Candidate ids ("c1"...) map to those paths for one step only: the next
//   step reads again. Acting (ACT_SCRIPT) walks the same path through the
//   same AX calls, checks the role is still the one read, then presses (a
//   row or cell is selected), focuses and types (System Events keystrokes),
//   presses a key, or scrolls.
// - The JXA bridge needs the AX functions bound with `id*` out-parameters
//   (ObjC.bindFunction): the default bridging refuses a Ref for CFTypeRef*.
//   A node's attributes come in one AXUIElementCopyMultipleAttributeValues
//   call; one call per attribute was about five times slower.
// - Nothing the person or the model said is ever part of a script: names,
//   paths and text go in as argv. execFile, never a shell.
// - Capturing a window needs Screen Recording, acting and reading need
//   Accessibility. Without them, the answer says how to grant them.
// - COWORK_COMPUTER_DRY_RUN=1: a click on a button, link or menu item whose
//   label starts a call, sends, buys, pays, deletes or posts stops before it,
//   and says so (isRiskyControl, src/shared/voice-risky-actions.ts).
// - The browser pane beside the chat (`app: "browser"`) is read and acted on
//   through the in-app browser's own page reading and steps (browser-sessions,
//   CDP underneath), with the page's element ids behind the candidate ids.
// - COWORK_VOICE_RECORD_DIR (unpackaged runs only): each step the executor
//   takes is appended to steps.jsonl there, for evals/voice_agent.

import type { PageSnapshot, StepRequest } from '../shared/browser-contract';
import { isRiskyControl } from '../shared/voice-risky-actions';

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
  // The window's default button (return presses it).
  default?: boolean;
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

// A window's own buttons carry no title, and their help text misleads
// ("this button also has an action to zoom the window"); a search field
// often has no label at all (Finder's).
const SUBROLE_LABELS: Record<string, string> = {
  AXCloseButton: 'Close window', AXMinimizeButton: 'Minimize window', AXZoomButton: 'Zoom window', AXFullScreenButton: 'Full screen',
  AXSearchField: 'Search',
};

export function labelOf(node: RawNode): string {
  const own = node.subrole ? SUBROLE_LABELS[node.subrole] : undefined;
  return clip(node.title || node.description || own || node.help || node.placeholder || '', MAX_LABEL_CHARS);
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

// Words too common in an objective to say which control it means.
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'show', 'open', 'turn', 'make', 'find', 'start', 'set', 'change', 'into', 'from', 'about', 'what', 'how', 'can', 'you', 'please', 'all', 'new', 'off', 'out', 'then', 'back']);
// Words of an objective that name a control by what it is for, not by its
// label: only where a recorded step needed it ("mute" is under Sound).
const SYNONYMS: Record<string, string[]> = {
  mut: ['sound'], volum: ['sound'], microphon: ['input', 'sound'], speaker: ['output', 'sound'],
  dark: ['appearance'], light: ['appearance'], accent: ['appearance'], brightness: ['displays'],
  repeat: ['keyboard'], delay: ['keyboard'], disk: ['storage'], version: ['about'], magnification: ['dock'],
  newest: ['date'], oldest: ['date'], biggest: ['size'], largest: ['size'], smallest: ['size'],
};

/** A word's simple stem, so "notifications" meets "Notification" and "muted" meets "mute". */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(?:s|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}
const words = (text: string) => String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
/** The objective's own words (and its inputs' names), stemmed, with the few synonyms that name a control's place. */
export function hintWords(hint: string): Set<string> {
  const out = new Set<string>();
  for (const w of words(hint)) {
    if (STOP_WORDS.has(w)) continue;
    const s = stem(w);
    out.add(s);
    for (const more of SYNONYMS[s] || []) out.add(stem(more));
  }
  return out;
}
// Two words meet when equal, or when the shorter (4 letters or more) starts
// the longer: "auto" meets "automatically".
const meets = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
/** How many of the objective's words a control's label and place share. */
export function relevance(text: string, hint: Set<string>): number {
  if (!hint.size) return 0;
  const own = words(text).map(stem);
  let n = 0;
  for (const w of hint) if (own.some((o) => meets(o, w))) n += 1;
  return n;
}

type Ranked = { order: number; rel: number; pinned: boolean; enabled: boolean; group: string };
/*
 * Which `max` of `items` to keep: the focused and the default control, then
 * the ones that share the most words with the objective (label and place),
 * no one container giving more than a third of the places; then the rest in
 * screen order, one container at a time in turn, enabled first. System
 * Settings' sidebar alone filled all 25 and left out the pane the person is
 * on. Returned in screen order.
 */
function pick<T extends Ranked>(items: T[], max: number): T[] {
  const perGroup = Math.ceil(max / 3);
  const counts = new Map<string, number>();
  const chosen = new Set<T>();
  const add = (k: T) => { counts.set(k.group, (counts.get(k.group) ?? 0) + 1); chosen.add(k); };
  for (const k of items.filter((i) => i.pinned)) if (chosen.size < max) add(k);
  for (const k of items.filter((i) => i.rel > 0).sort((a, b) => b.rel - a.rel || a.order - b.order)) {
    if (chosen.size >= max) break;
    if (!chosen.has(k) && (counts.get(k.group) ?? 0) < perGroup) add(k);
  }
  // Round robin over the containers, each in screen order.
  const fill = (list: T[]) => {
    const queues = new Map<string, T[]>();
    for (const k of list) if (!chosen.has(k)) queues.set(k.group, [...(queues.get(k.group) ?? []), k]);
    while (chosen.size < max && queues.size) {
      for (const [group, queue] of queues) {
        if (chosen.size >= max) break;
        const k = queue.shift();
        if (k) add(k);
        if (!queue.length) queues.delete(group);
      }
    }
  };
  fill(items.filter((k) => k.enabled));
  fill(items);
  return [...chosen].sort((a, b) => a.order - b.order);
}

/**
 * The controls worth offering, at most `max`, in reading order, with ids
 * "c1"... for this step, ranked by `pick` against `hint` (the objective and
 * its inputs' names). Unlabelled controls go unless they take text (a search
 * field with no label is still where to type). Controls that read the same
 * (role, label, value and place) are offered once. `ids` maps each id back
 * to the control's path.
 */
export function cutCandidates(nodes: RawNode[], max = MAX_CANDIDATES, hint = ''): { candidates: Candidate[]; ids: Map<string, RawNode> } {
  const hinted = hintWords(hint);
  const byPath = new Map(nodes.map((n) => [key(n.path), n]));
  const seen = new Set<string>();
  const kept: (Ranked & { node: RawNode })[] = [];
  nodes.forEach((node, order) => {
    if (!isActionable(node)) return;
    const label = labelOf(node);
    if (!label && !TEXT_ROLES.has(node.role)) return;
    const where = pathLabel(node, byPath);
    const same = `${node.role}|${label}|${clip(node.value, MAX_VALUE_CHARS)}|${where}`;
    if (seen.has(same)) return;
    seen.add(same);
    kept.push({
      node, order, group: where, rel: relevance(`${label} ${where}`, hinted),
      pinned: node.focused === true || node.default === true, enabled: node.enabled !== false,
    });
  });
  const ids = new Map<string, RawNode>();
  const candidates = pick(kept, max).map(({ node, group }, i) => {
    const id = `c${i + 1}`;
    ids.set(id, node);
    return {
      id,
      role: node.role,
      label: labelOf(node),
      value: node.role === 'AXSecureTextField' ? '' : clip(node.value, MAX_VALUE_CHARS),
      enabled: node.enabled !== false,
      focused: node.focused === true,
      path: group,
    };
  });
  return { candidates, ids };
}

/** Whether a click on this control calls, sends, buys, pays, deletes or posts (src/shared/voice-risky-actions). */
export const isRisky = isRiskyControl;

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
// Bound with an out-parameter of type id: the default bridging refuses a Ref for CFTypeRef*.
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
ObjC.bindFunction('AXUIElementCopyMultipleAttributeValues', ['int', ['id', 'id', 'int', 'id*']]);
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('CGWindowListCopyWindowInfo', ['id', ['unsigned int', 'unsigned int']]);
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
      // The bundle's file name too: Zoom runs as "Zoom" from zoom.us.app.
      let file = '';
      try { file = String(ObjC.unwrap(a.bundleURL.lastPathComponent) || '').replace(/[.]app$/i, '').toLowerCase(); } catch (e) { file = ''; }
      if (name === wanted || bid === wanted || file === wanted || name.startsWith(wanted + ' ') || name.startsWith(wanted + '.')) { app = a; break; }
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
    try { return ObjC.deepUnwrap(raw); } catch (e) { return undefined; }
  };
  const text = (el, name) => { const v = val(get(el, name)); return (typeof v === 'string' || typeof v === 'number') ? String(v) : undefined; };
  // Every attribute a node needs in one call: one call per attribute costs
  // about five times as much on a Finder window.
  const NAMES = ['AXRole', 'AXTitle', 'AXDescription', 'AXSubrole', 'AXValue', 'AXHelp', 'AXPlaceholderValue', 'AXEnabled', 'AXFocused', 'AXChildren'];
  const ATTRS = $(NAMES);
  // deepUnwrap turns the strings and booleans into JS values and the children
  // into an array of elements; a missing attribute comes back as an object.
  const readNode = (el) => {
    const out = Ref();
    if ($.AXUIElementCopyMultipleAttributeValues(el, ATTRS, 0, out) !== 0 || !out[0]) return null;
    let values;
    try { values = ObjC.deepUnwrap(out[0]); } catch (e) { return null; }
    if (!Array.isArray(values)) return null;
    const got = {};
    for (let i = 0; i < NAMES.length; i += 1) {
      const v = values[i];
      if (typeof v === 'string' || typeof v === 'boolean') got[NAMES[i]] = v;
      else if (typeof v === 'number') got[NAMES[i]] = String(v);
      else if (Array.isArray(v)) got[NAMES[i]] = v;
    }
    return got;
  };
  // A row or a cell (or an unnamed button) is often named only by the text inside it.
  const innerText = (got, depth) => {
    const arr = got && got.AXChildren;
    if (!arr) return undefined;
    const n = Math.min(arr.length, 6);
    for (let i = 0; i < n; i += 1) {
      const kid = readNode(arr[i]);
      if (!kid) continue;
      if (kid.AXRole === 'AXStaticText' || kid.AXRole === 'AXTextField') { const v = kid.AXValue || kid.AXTitle; if (v) return v; }
      if (kid.AXRole === 'AXImage' && kid.AXDescription) return kid.AXDescription;
      if (depth > 0) { const v = innerText(kid, depth - 1); if (v) return v; }
    }
    return undefined;
  };
  const root = $.AXUIElementCreateApplication(pid);
  const win = get(root, 'AXFocusedWindow') || (() => {
    const all = get(root, 'AXWindows');
    if (!all) return undefined;
    const arr = all;
    return Number(arr.count) ? arr.objectAtIndex(0) : undefined;
  })();
  if (!win) return JSON.stringify({ error: 'no-window', app: appName, pid });
  // The default button (the one return presses), known by its title.
  let defaultTitle;
  try { const d = get(win, 'AXDefaultButton'); if (d) defaultTitle = text(d, 'AXTitle'); } catch (e) { defaultTitle = undefined; }
  const CONTROLS = ${JSON.stringify([...ACTIONABLE_ROLES])};
  const nodes = [];
  const MAX_INNER = 60;
  let inner = 0;
  let truncated = false;
  const queue = [{ el: win, path: [] }];
  while (queue.length) {
    const { el, path } = queue.shift();
    if (nodes.length >= maxNodes) { truncated = true; break; }
    const got = readNode(el);
    if (!got) continue;
    const role = got.AXRole || '';
    const node = { path, role };
    const control = CONTROLS.indexOf(role) >= 0;
    node.title = got.AXTitle;
    node.subrole = got.AXSubrole;
    if (control) {
      node.description = got.AXDescription;
      node.value = got.AXValue;
      node.help = got.AXHelp;
      node.placeholder = got.AXPlaceholderValue;
      node.enabled = got.AXEnabled !== false;
      node.focused = got.AXFocused === true;
      if (defaultTitle && role === 'AXButton' && got.AXTitle === defaultTitle) { node.default = true; defaultTitle = undefined; }
      // The text inside is looked up for the first MAX_INNER controls only:
      // past them a long list's rows cost more than they can be worth.
      if (!node.title && !node.description && inner < MAX_INNER) { inner += 1; node.description = innerText(got, 2); }
    } else if (!node.title) {
      node.description = got.AXDescription;
    }
    nodes.push(node);
    if (path.length >= maxDepth || control) continue;
    const arr = got.AXChildren;
    if (!arr) continue;
    for (let i = 0; i < arr.length; i += 1) queue.push({ el: arr[i], path: path.concat([i]) });
  }
  let windowId = null;
  const winTitle = text(win, 'AXTitle') || '';
  try {
    // Every window, not only those on screen: the app's window can be on
    // another Space. Its place and size pick it out among the app's windows
    // (Zoom has several, some untitled, some blank); its title only when
    // those can't be read. No match, no id: never another window.
    const pair = (v, a, b) => {
      const d = v ? String(ObjC.unwrap(v.description) || '') : '';
      const m = d.match(new RegExp(a + ':(-?[0-9.]+) ' + b + ':(-?[0-9.]+)'));
      return m ? [Number(m[1]), Number(m[2])] : null;
    };
    const at = pair(get(win, 'AXPosition'), 'x', 'y');
    const size = pair(get(win, 'AXSize'), 'w', 'h');
    const list = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(0, 0)) || [];
    const mine = list.filter((w) => w.kCGWindowOwnerPID === pid && w.kCGWindowLayer === 0 && w.kCGWindowBounds && w.kCGWindowBounds.Height > 60);
    const near = (a, b) => Math.abs(a - b) <= 2;
    const fits = (w) => at && size && near(w.kCGWindowBounds.X, at[0]) && near(w.kCGWindowBounds.Y, at[1]) && near(w.kCGWindowBounds.Width, size[0]) && near(w.kCGWindowBounds.Height, size[1]);
    const placed = mine.filter(fits);
    const pick = placed.find((w) => (w.kCGWindowName || '') === winTitle) || placed[0]
      || (at && size ? null : mine.find((w) => winTitle && (w.kCGWindowName || '') === winTitle));
    if (pick) windowId = pick.kCGWindowNumber;
  } catch (e) { windowId = null; }
  return JSON.stringify({ app: appName, pid, window_title: winTitle, window_id: windowId, nodes, truncated, ms: Date.now() - t0 });
}
`;

// System Events' key codes for the keys /voice/step may ask for.
export const KEY_CODES: Record<string, number> = { return: 36, escape: 53, tab: 48, down: 125, up: 126 };

export const ACT_SCRIPT = `
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['id', 'id*']]);
ObjC.bindFunction('AXUIElementPerformAction', ['int', ['id', 'id']]);
ObjC.bindFunction('AXUIElementSetAttributeValue', ['int', ['id', 'id', 'id']]);
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('CGWindowListCopyWindowInfo', ['id', ['unsigned int', 'unsigned int']]);
function run(argv) {
  const pid = Number(argv[0]);
  const path = JSON.parse(argv[1] || '[]');
  const role = argv[2] || '';
  const op = argv[3];
  const text = argv[4] || '';
  const keyCode = Number(argv[5] || 0);
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (!app || !app.processIdentifier) return JSON.stringify({ error: 'gone' });
  app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
  delay(0.1);
  const se = Application('System Events');
  if (op === 'key') { se.keyCode(keyCode); return JSON.stringify({ ok: true }); }
  const get = (el, name) => { const r = Ref(); return $.AXUIElementCopyAttributeValue(el, $(name), r) === 0 ? r[0] : undefined; };
  let el = get($.AXUIElementCreateApplication(pid), 'AXFocusedWindow');
  for (const i of path) {
    const kids = el && get(el, 'AXChildren');
    el = kids && i < Number(kids.count) ? kids.objectAtIndex(i) : undefined;
  }
  if (!el) return JSON.stringify({ error: 'changed' });
  const isRole = ObjC.unwrap(get(el, 'AXRole'));
  if (role && isRole !== role) return JSON.stringify({ error: 'changed' });
  const actions = (() => { const r = Ref(); return $.AXUIElementCopyActionNames(el, r) === 0 && r[0] ? ObjC.deepUnwrap(r[0]) : []; })();
  // An AXValue's point or size, from its description ("x:12.0 y:34.0", "w:… h:…").
  const pair = (v, a, b) => {
    const d = v ? String(ObjC.unwrap(v.description) || '') : '';
    const m = d.match(new RegExp(a + ':(-?[0-9.]+) ' + b + ':(-?[0-9.]+)'));
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  const center = () => {
    const p = pair(get(el, 'AXPosition'), 'x', 'y');
    const z = pair(get(el, 'AXSize'), 'w', 'h');
    return p && z && z[0] > 0 && z[1] > 0 ? { x: p[0] + z[0] / 2, y: p[1] + z[1] / 2 } : null;
  };
  // A real click, only where the app's own window is the frontmost one at
  // that point: never into whatever else is on screen there.
  const click = () => {
    const c = center();
    if (!c) return false;
    const front = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(1 | 16, 0)) || [];
    const top = front.find((w) => w.kCGWindowLayer === 0 && w.kCGWindowBounds
      && c.x >= w.kCGWindowBounds.X && c.x < w.kCGWindowBounds.X + w.kCGWindowBounds.Width
      && c.y >= w.kCGWindowBounds.Y && c.y < w.kCGWindowBounds.Y + w.kCGWindowBounds.Height);
    if (!top || top.kCGWindowOwnerPID !== pid) return false;
    const at = $.CGPointMake(c.x, c.y);
    $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 1, at, 0));
    $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 2, at, 0));
    return true;
  };
  if (op === 'press') {
    // A button presses; a row or cell (no press action) is selected, as a click would.
    // Selecting a row through AX doesn't open it (a Finder sidebar row stays
    // put), so a row is clicked, and selected only when it can't be.
    if (actions.indexOf('AXPress') >= 0 && $.AXUIElementPerformAction(el, $('AXPress')) === 0) return JSON.stringify({ ok: true });
    if (click()) return JSON.stringify({ ok: true });
    if ((isRole === 'AXRow' || isRole === 'AXCell') && $.AXUIElementSetAttributeValue(el, $('AXSelected'), $.NSNumber.numberWithBool(true)) === 0) return JSON.stringify({ ok: true });
    return JSON.stringify({ error: 'no-press' });
  }
  if (op === 'type') {
    if ($.AXUIElementSetAttributeValue(el, $('AXFocused'), $.NSNumber.numberWithBool(true)) !== 0) click();
    delay(0.15);
    se.keystroke(text);
    return JSON.stringify({ ok: true });
  }
  if (op === 'scroll') {
    const page = text === 'up' ? 'AXScrollUpByPage' : 'AXScrollDownByPage';
    if (actions.indexOf(page) >= 0 && $.AXUIElementPerformAction(el, $(page)) === 0) return JSON.stringify({ ok: true });
    se.keyCode(text === 'up' ? 116 : 121);
    return JSON.stringify({ ok: true });
  }
  return JSON.stringify({ error: 'bad-op' });
}
`;

type ExecFile = (file: string, args: string[], options?: { timeout?: number; maxBuffer?: number }) => Promise<{ stdout: string; stderr: string }>;

/** The browser pane's page, read and acted on the way the agent's browser steps are (browser-sessions.ts). */
export interface PaneDriver {
  page: (maxText: number) => Promise<PageSnapshot>;
  act: (request: StepRequest) => Promise<unknown>;
  // The page as a JPEG (its view only, no labels drawn), for a frame.
  screenshot?: (quality: number) => Promise<{ jpeg: Buffer; width: number; height: number }>;
}

export interface NavDeps {
  platform: NodeJS.Platform;
  execFile: ExecFile;
  isTrusted: () => boolean;
  // 'granted' | 'denied' | 'not-determined' | ...
  screenAccess: () => string;
  // An image (a file, or encoded bytes) to a JPEG at `size`, base64 without a prefix.
  downscale: (image: string | Buffer, size: (w: number, h: number) => { width: number; height: number }, quality: number) => Promise<{ base64: string; width: number; height: number }>;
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
export function paneCandidates(page: PageSnapshot, max = MAX_CANDIDATES, hint = ''): { candidates: Candidate[]; ids: Map<string, number> } {
  const hinted = hintWords(hint);
  const ids = new Map<string, number>();
  const visible = (page.elements || []).filter((e) => !e.offscreen && (e.name || /text|search|combo/.test(e.role)));
  // Ranked as an app's controls are, with no containers to share places.
  const ranked = visible.map((e, order) => ({ e, order, group: String(order), rel: relevance(e.name || '', hinted), pinned: false, enabled: !e.disabled }));
  const kept = pick(ranked, max).map((k) => k.e);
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
/** A captured frame: base64 JPEG, its size, and how long the capture took. */
export type Frame = { frame?: string; width?: number; height?: number; bytes?: number; ms?: number; error?: string };
type ActAnswer = { ok?: boolean; error?: string; dryRun?: boolean; label?: string; ask?: string };

/** One navigation session: the last read's ids, so an act names "c3" and main knows where it is. */
export function createComputerNav(deps: NavDeps) {
  let last:
    | { source: 'app'; pid: number; window_id: number | null; ids: Map<string, RawNode>; labels: Map<string, Candidate> }
    | { source: 'pane'; ids: Map<string, number>; labels: Map<string, Candidate> }
    | null = null;
  const open = async (where: string) => {
    try { await deps.execFile('open', [where], { timeout: 10_000 }); } catch { /* the words say where */ }
  };
  const notMac = { error: 'That only works in the desktop app on a Mac.' };

  async function readPane(hint = ''): Promise<{ observation?: Observation; error?: string }> {
    const pane = deps.pane();
    if (!pane) return { error: "The browser isn't open beside the chat." };
    const started = deps.now();
    let page: PageSnapshot;
    try { page = await pane.page(2000); } catch { return { error: "I couldn't read the page in the browser." }; }
    const { candidates, ids } = paneCandidates(page, MAX_CANDIDATES, hint);
    last = { source: 'pane', ids, labels: new Map(candidates.map((c) => [c.id, c])) };
    return {
      observation: {
        source: 'pane', app: 'Browser', pid: null, window_title: page.title || page.url, window_id: null,
        candidates, read_ms: deps.now() - started, node_count: (page.elements || []).length,
      },
    };
  }

  /** `app`: an app's name, "" for the front app, "browser" for the browser pane. */
  /** `hint`: the objective, whose words keep matching controls in the cut. */
  async function read(app = '', hint = ''): Promise<{ observation?: Observation; error?: string }> {
    if (app.toLowerCase() === 'browser') return readPane(hint);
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
    const { candidates, ids } = cutCandidates(raw.nodes || [], MAX_CANDIDATES, hint);
    last = { source: 'app', pid: raw.pid, window_id: raw.window_id ?? null, ids, labels: new Map(candidates.map((c) => [c.id, c])) };
    return {
      observation: {
        source: 'app', app: raw.app, pid: raw.pid, window_title: raw.window_title || '', window_id: raw.window_id ?? null,
        candidates, read_ms: deps.now() - started, node_count: (raw.nodes || []).length,
      },
    };
  }

  /* A click on a button, link or menu item that calls, sends, buys, pays,
     deletes or posts is refused unless `confirmed`, and always in a dry run. */
  function guard(role: string, label: string, action: string, confirmed: boolean): ActAnswer | null {
    if (action !== 'click' || !isRisky(role, label)) return null;
    if (deps.dryRun) return { dryRun: true, label };
    if (!confirmed) return { ask: label, label };
    return null;
  }

  async function actPane(given: Act, ids: Map<string, number>, labels: Map<string, Candidate>): Promise<ActAnswer> {
    const pane = deps.pane();
    if (!pane) return { error: "The browser isn't open beside the chat." };
    const element = given.target ? ids.get(given.target) : undefined;
    const shown = given.target ? labels.get(given.target) : undefined;
    const label = shown?.label || String(given.key || '');
    let step: StepRequest['step'];
    if (given.action === 'press_key') {
      const key = PANE_KEYS[String(given.key)];
      if (!key) return { error: `There is no key called ${given.key}.` };
      step = { action: 'press', key };
    } else {
      if (!element) return { error: `There is no control ${given.target}.` };
      const stop = guard(shown?.role || '', label, given.action, given.confirmed === true);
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
      const stop = guard(node.role, label, given.action, given.confirmed === true);
      if (stop) return stop;
      const op = { click: 'press', type: 'type', scroll: 'scroll' }[given.action as 'click' | 'type' | 'scroll'];
      if (!op) return { error: `There is no action ${given.action}.` };
      // The text to type, or a scroll's direction.
      const arg = op === 'type' ? String(given.text || '') : op === 'scroll' ? (given.direction === 'up' ? 'up' : 'down') : '';
      args = [String(last.pid), JSON.stringify(node.path), node.role, op, arg, ''];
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

  /* The window last read (or the page beside the chat) as a JPEG, longest
     side at most FRAME_MAX_SIDE, for a step the controls alone leave unclear.
     Only that app's window is captured, never the screen. `quiet`: without
     Screen Recording, say so but don't open System Settings (the executor
     asks for frames on its own, mid-call). */
  async function capture(quiet = false): Promise<Frame> {
    if (!last) return { error: 'Nothing has been read yet.' };
    const started = deps.now();
    const fit = (w: number, h: number) => frameSize(w, h, { maxSide: FRAME_MAX_SIDE, minSide: FRAME_MIN_SIDE });
    const frame = (shot: { base64: string; width: number; height: number }): Frame => ({
      frame: shot.base64, width: shot.width, height: shot.height, bytes: Math.floor((shot.base64.length * 3) / 4), ms: deps.now() - started,
    });
    if (last.source === 'pane') {
      const pane = deps.pane();
      if (!pane?.screenshot) return { error: "The browser isn't open beside the chat." };
      try {
        const page = await pane.screenshot(FRAME_QUALITY);
        return frame(await deps.downscale(page.jpeg, fit, FRAME_QUALITY));
      } catch {
        return { error: "I couldn't capture the page." };
      }
    }
    if (deps.platform !== 'darwin') return notMac;
    if (!last.window_id) return { error: "I couldn't find the window to look at." };
    if (deps.screenAccess() !== 'granted') {
      if (!quiet) await open(SCREEN_PANE);
      return { error: needsScreen(deps.appName) };
    }
    const file = deps.tempFile();
    try {
      await deps.execFile('screencapture', ['-x', '-o', '-t', 'png', '-l', String(Math.trunc(last.window_id)), file], { timeout: 10_000 });
      return frame(await deps.downscale(file, fit, FRAME_QUALITY));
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
    if (op === 'read') return nav.read(typeof given.app === 'string' ? given.app : '', typeof given.hint === 'string' ? given.hint.slice(0, 500) : '');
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
    if (op === 'capture') return nav.capture(given.quiet === true);
    if (op === 'record') return nav.record(given.step);
    return { error: `There is no operation ${String(op)}.` };
  });
}
