// The voice call's computer navigation (ENG-5770, macOS only): the voice
// steps' decision loop (lib/voice/computerNav.js, against POST /decide) reads
// the target app's controls, acts on one, and asks for a frame only when a
// step is unclear. It runs on the computer-control helper (ENG-5748), in
// process, through the bridge's own calls (computer-bridge.ts ComputerOps):
// the same parsing, frame mapping, refusals, stop keys and confirm pill as
// anton's `computer` tool. One setting (Settings > Agent > Computer control),
// one helper, one loop.
//
// - read: observe {frame: false, target_app}: the helper's element table
//   alone, no capture and no Screen Recording. The table is cut to the
//   MAX_CANDIDATES controls worth offering (cutCandidates), ranked against
//   the objective's words and the items' container `path`. Candidate ids
//   ("c1"...) map to the table's element numbers for one step only.
// - act: el_press, el_type (select all, then insert), press, or a scroll at
//   the control, on the table and frame that read returned. The helper
//   checks the element is still the one read (stale_target).
// - capture: observe {window: true}: the target app's window alone, long
//   side at most 768, password fields masked or the frame held.
// - Roles: the helper's (lowercased AX, "button") are mapped to AX names in
//   one place (axRole) for the ranking, the guard and the decision model.
// - COWORK_COMPUTER_DRY_RUN=1: a click on a button, link or menu item whose
//   label deletes, buys or pays, or sends, posts or calls stops before it,
//   and says so (isRiskyControl, src/shared/voice-risky-actions.ts). Outside
//   a dry run such a click asks only when its category's "Ask before" switch
//   is on (deleting only, by default): one yes, on the helper's confirm pill
//   or out loud, whichever comes first (`confirm`).
// - The browser pane beside the chat (`app: "browser"`) is read and acted on
//   through the in-app browser's own page reading and steps (browser-sessions,
//   CDP underneath), with the page's element ids behind the candidate ids.
// - COWORK_VOICE_RECORD_DIR (unpackaged runs only): each step the executor
//   takes is appended to steps.jsonl there, for evals/voice_agent.

import type { PageSnapshot, StepRequest } from '../shared/browser-contract';
import { ComputerError } from '../shared/computer-contract';
import { ASK_BEFORE_DEFAULTS, askBeforeOf, asksBefore, isRiskyControl, type AskBefore } from '../shared/voice-risky-actions';
import type { ComputerOps } from './computer-bridge';

export const MAX_CANDIDATES = 25;
export const MAX_VALUE_CHARS = 80;
export const MAX_LABEL_CHARS = 120;

/** One element of the helper's table (contract v1.1). */
export interface HelperItem {
  n: number;
  role: string;
  name?: string | null;
  value?: string | null;
  enabled?: boolean;
  layer?: string | null;
  dialog?: string | null;
  x: number;
  y: number;
  w?: number;
  h?: number;
  path?: string;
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

// The AX roles the ranking and the guard name. The helper gives each
// lowercased without "AX" (contract: `role`); axRole maps it back here, and
// only here.
const AX_ROLE_NAMES = [
  'AXButton', 'AXTextField', 'AXTextArea', 'AXSearchField', 'AXSecureTextField', 'AXCheckBox', 'AXRadioButton',
  'AXPopUpButton', 'AXMenuButton', 'AXMenuItem', 'AXMenuBarItem', 'AXLink', 'AXComboBox', 'AXSlider', 'AXIncrementor',
  'AXDisclosureTriangle', 'AXTab', 'AXCell', 'AXRow', 'AXSegmentedControl', 'AXColorWell', 'AXDockItem',
  'AXStaticText', 'AXImage', 'AXGroup', 'AXWindow', 'AXSheet', 'AXDialog', 'AXToolbar', 'AXList', 'AXTable', 'AXOutline',
  'AXRadioGroup', 'AXTabGroup', 'AXScrollArea', 'AXSplitGroup', 'AXWebArea', 'AXHeading', 'AXMenu', 'AXMenuBar', 'AXSwitch',
  'AXToggle', 'AXValueIndicator', 'AXStepper', 'AXDateField', 'AXTimeField',
];
const AX_ROLES = new Map(AX_ROLE_NAMES.map((r) => [r.slice(2).toLowerCase(), r]));
/** The helper's role ("button", "searchfield") as its AX name ("AXButton", "AXSearchField"). */
export function axRole(role: string): string {
  const r = String(role || '').trim();
  if (!r) return 'AXUnknown';
  if (r.startsWith('AX')) return r;
  return AX_ROLES.get(r.toLowerCase()) ?? `AX${r[0].toUpperCase()}${r.slice(1)}`;
}

// Roles a person acts on. AXStaticText and the like only label others.
const ACTIONABLE_ROLES = new Set([
  'AXButton', 'AXTextField', 'AXTextArea', 'AXSearchField', 'AXCheckBox', 'AXRadioButton',
  'AXPopUpButton', 'AXMenuButton', 'AXMenuItem', 'AXMenuBarItem', 'AXLink', 'AXComboBox', 'AXSlider', 'AXIncrementor',
  'AXDisclosureTriangle', 'AXTab', 'AXCell', 'AXRow', 'AXSegmentedControl', 'AXColorWell', 'AXDockItem', 'AXSwitch', 'AXToggle',
]);
const TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox']);

const clip = (text: unknown, max: number) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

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
 * The controls worth offering from the helper's table, at most `max`, in
 * reading order, with ids "c1"... for this step, ranked by `pick` against
 * `hint` (the objective and its inputs' names). Unlabelled controls go unless
 * they take text (a search field with no label is still where to type).
 * Controls that read the same (role, label, value and place) are offered
 * once. An open menu, sheet or dialog's controls (the helper lists them
 * first) are kept first. `ids` maps each id back to the table's item.
 */
export function cutCandidates(items: HelperItem[], max = MAX_CANDIDATES, hint = ''): { candidates: Candidate[]; ids: Map<string, HelperItem> } {
  const hinted = hintWords(hint);
  const seen = new Set<string>();
  const kept: (Ranked & { item: HelperItem; role: string })[] = [];
  items.forEach((item, order) => {
    const role = axRole(item.role);
    if (!ACTIONABLE_ROLES.has(role)) return;
    const label = clip(item.name, MAX_LABEL_CHARS);
    if (!label && !TEXT_ROLES.has(role)) return;
    const where = clip(item.path, MAX_LABEL_CHARS);
    const same = `${role}|${label}|${clip(item.value, MAX_VALUE_CHARS)}|${where}`;
    if (seen.has(same)) return;
    seen.add(same);
    kept.push({
      item, role, order, group: where, rel: relevance(`${label} ${where}`, hinted),
      pinned: Boolean(item.layer), enabled: item.enabled !== false,
    });
  });
  const ids = new Map<string, HelperItem>();
  const candidates = pick(kept, max).map(({ item, role, group }, i) => {
    const id = `c${i + 1}`;
    ids.set(id, item);
    return {
      id,
      role,
      label: clip(item.name, MAX_LABEL_CHARS),
      value: clip(item.value, MAX_VALUE_CHARS),
      enabled: item.enabled !== false,
      focused: false,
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


/** The browser pane's page, read and acted on the way the agent's browser steps are (browser-sessions.ts). */
export interface PaneDriver {
  page: (maxText: number) => Promise<PageSnapshot>;
  act: (request: StepRequest) => Promise<unknown>;
  // The page as a JPEG (its view only, no labels drawn), for a frame.
  screenshot?: (quality: number) => Promise<{ jpeg: Buffer; width: number; height: number }>;
}

/** Computer control, when its setting is on and the helper runs. */
export interface ComputerAccess {
  ops: ComputerOps;
  permissions: () => { accessibility: boolean; screen: boolean };
  /** Closes the confirm pill, if one is up (the person said yes or no out loud). */
  dismissConfirm: () => void;
}

export interface NavDeps {
  platform: NodeJS.Platform;
  /** Null while Computer control is off (or the helper isn't there). */
  computer: () => ComputerAccess | null;
  /** Opens a System Settings privacy pane ("accessibility" | "screen"). */
  openPrivacy: (pane: 'accessibility' | 'screen') => Promise<void> | void;
  // Encoded image bytes to a JPEG at `size`, base64 without a prefix (the browser pane's frame).
  downscale: (image: Buffer, size: (w: number, h: number) => { width: number; height: number }, quality: number) => Promise<{ base64: string; width: number; height: number }>;
  pane: () => PaneDriver | null;
  // Appends one line to the step recording, when recording is on (dev only).
  record: ((line: string) => Promise<void>) | null;
  appName: string;
  dryRun: boolean;
  now: () => number;
}

export const needsAccessibility = (appName: string) => `I need permission to use other apps for you. Tell the person: open System Settings, then Privacy & Security, then Accessibility, turn on ${appName}, and ask again. I've opened that page for them.`;
export const needsScreen = (appName: string) => `I need permission to see the screen. Tell the person: open System Settings, then Privacy & Security, then Screen & System Audio Recording, turn on ${appName}, then quit and reopen it. I've opened that page for them.`;
export const CONTROL_OFF = 'Computer control is off. Tell the person: turn it on in Settings, then Agent, then Computer control, and ask again.';

// A frame for a decision model (ARCHITECTURE.md section 5): JPEG, longest side <= 768.
export const FRAME_MAX_SIDE = 768;
export const FRAME_MIN_SIDE = 280;
export const FRAME_QUALITY = 60;
// How long the confirm pill waits for an answer in a voice call (people
// answer out loud more slowly than they click); running out is a no. The
// renderer may ask for 5 to 60 seconds.
export const CONFIRM_COUNTDOWN_S = 20;
const MIN_VOICE_COUNTDOWN_S = 5;
const MAX_VOICE_COUNTDOWN_S = 60;
// A scroll at a control, in frame pixels.
const SCROLL_PX = 400;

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
// The keys a step may press on an app (the helper's names).
export const APP_KEYS = new Set(['return', 'escape', 'tab', 'down', 'up']);

type Act = { action: string; target?: string; text?: string; key?: string; direction?: string; confirmed?: boolean; ask?: AskBefore };
/** A captured frame: base64 JPEG, its size, and how long the capture took. */
export type Frame = { frame?: string; width?: number; height?: number; bytes?: number; ms?: number; error?: string };
type ActAnswer = { ok?: boolean; error?: string; dryRun?: boolean; label?: string; ask?: string };

/* The table the last read returned, by app. */
type AppRead = { source: 'app'; app: string; frame_seq: number; table_id: string; ids: Map<string, HelperItem>; labels: Map<string, Candidate> };

/** The most common first place of the items: their window, as a title. */
function windowTitle(items: HelperItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const first = String(item.path || '').split(' > ')[0];
    if (first) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/* The words for an /act result that failed. */
function actError(code: string): string {
  if (code === 'stale_target' || code === 'element_missing') return 'The window changed before I could act.';
  if (code === 'element_disabled') return "That control isn't available right now.";
  if (code === 'stopped') return 'Stopped by the person.';
  if (code === 'self_target') return "I won't act on this app's own window.";
  return "That didn't work.";
}

/** One navigation session: the last read's ids, so an act names "c3" and main knows where it is. */
export function createComputerNav(deps: NavDeps) {
  let last:
    | AppRead
    | { source: 'pane'; ids: Map<string, number>; labels: Map<string, Candidate> }
    | null = null;
  const notMac = { error: 'That only works in the desktop app on a Mac.' };

  /* Computer control and Accessibility, or the words for what's missing. */
  async function ready(): Promise<{ computer: ComputerAccess } | { error: string }> {
    if (deps.platform !== 'darwin') return notMac;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    if (!computer.permissions().accessibility) {
      await deps.openPrivacy('accessibility');
      return { error: needsAccessibility(deps.appName) };
    }
    return { computer };
  }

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
    const gate = await ready();
    if ('error' in gate) return gate;
    const started = deps.now();
    let answer: Record<string, unknown>;
    try {
      answer = await gate.computer.ops.observe({ frame: false, elements: true, ...(app ? { target_app: app } : {}) });
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') {
        await deps.openPrivacy('accessibility');
        return { error: needsAccessibility(deps.appName) };
      }
      return { error: "I couldn't read the app's window." };
    }
    const held = answer.frames_held as { reason?: string } | null | undefined;
    if (held?.reason === 'accessibility_off') {
      await deps.openPrivacy('accessibility');
      return { error: needsAccessibility(deps.appName) };
    }
    const frame = answer.frame as { seq?: number } | null | undefined;
    const elements = answer.elements as { table_id?: string; app?: string; bundle?: string; pid?: number; items?: HelperItem[] } | null | undefined;
    if (!frame || typeof frame.seq !== 'number' || !elements?.table_id) return { error: `${app || 'That app'} isn't open.` };
    // An app that isn't running reads as the frontmost one: that is not the app asked for.
    const asked = app.trim().toLowerCase();
    if (asked && asked !== String(elements.app || '').toLowerCase() && asked !== String(elements.bundle || '').toLowerCase()) {
      return { error: `${app} isn't open.` };
    }
    const items = elements.items || [];
    const appName = String(elements.app || app);
    if (!items.length) return { error: `${appName} has no window open.` };
    const { candidates, ids } = cutCandidates(items, MAX_CANDIDATES, hint);
    last = { source: 'app', app: appName, frame_seq: frame.seq, table_id: elements.table_id, ids, labels: new Map(candidates.map((c) => [c.id, c])) };
    return {
      observation: {
        source: 'app', app: appName, pid: typeof elements.pid === 'number' ? elements.pid : null, window_title: windowTitle(items), window_id: null,
        candidates, read_ms: deps.now() - started, node_count: items.length,
      },
    };
  }

  /* A click on a button, link or menu item that deletes, buys or pays, or
     sends, posts or calls: stopped before in a dry run, whatever `ask` says;
     otherwise refused unless `confirmed` when its category asks (the "Ask
     before" switches, deleting only by default). */
  function guard(role: string, label: string, action: string, confirmed: boolean, ask: AskBefore = ASK_BEFORE_DEFAULTS): ActAnswer | null {
    if (action !== 'click' || !isRisky(role, label)) return null;
    if (deps.dryRun) return { dryRun: true, label };
    if (!confirmed && asksBefore(role, label, ask)) return { ask: label, label };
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
      const stop = guard(shown?.role || '', label, given.action, given.confirmed === true, given.ask);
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
    const gate = await ready();
    if ('error' in gate) return gate;
    let commands: Record<string, unknown>[];
    let label: string;
    if (given.action === 'press_key') {
      const key = String(given.key);
      if (!APP_KEYS.has(key)) return { error: `There is no key called ${given.key}.` };
      commands = [{ op: 'press', keys: [key] }];
      label = key;
    } else {
      const item = given.target ? last.ids.get(given.target) : undefined;
      const shown = given.target ? last.labels.get(given.target) : undefined;
      if (!item || !shown) return { error: `There is no control ${given.target}.` };
      label = shown.label || shown.role;
      const stop = guard(shown.role, label, given.action, given.confirmed === true, given.ask);
      if (stop) return stop;
      if (given.action === 'click') commands = [{ op: 'el_press', n: item.n }];
      // Replaces what the field holds: focus, select all, then insert.
      else if (given.action === 'type') commands = [{ op: 'el_focus', n: item.n }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: item.n, text: String(given.text || '') }];
      else if (given.action === 'scroll') commands = [{ op: 'scroll', x: item.x, y: item.y, dx: 0, dy: given.direction === 'up' ? -SCROLL_PX : SCROLL_PX }];
      else return { error: `There is no action ${given.action}.` };
    }
    try {
      const answer = await gate.computer.ops.act({ frame_seq: last.frame_seq, table_id: last.table_id, commands });
      const results = (answer.results as { ok?: boolean; error?: string }[] | undefined) ?? [];
      const failed = results.find((r) => !r.ok);
      if (failed || results.length !== commands.length) {
        const code = String(failed?.error || '');
        if (code === 'permission_missing') { await deps.openPrivacy('accessibility'); return { error: needsAccessibility(deps.appName), label }; }
        return { error: actError(code), label };
      }
      return { ok: true, label };
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') { await deps.openPrivacy('accessibility'); return { error: needsAccessibility(deps.appName), label }; }
      return { error: "That didn't work.", label };
    }
  }

  /* The app's window last read (or the page beside the chat) as a JPEG,
     longest side at most FRAME_MAX_SIDE, for a step the controls alone leave
     unclear. Only that app's window is captured, never the screen. `quiet`:
     without Screen Recording, say so but don't open System Settings (the
     executor asks for frames on its own, mid-call). */
  async function capture(quiet = false): Promise<Frame> {
    if (!last) return { error: 'Nothing has been read yet.' };
    const started = deps.now();
    if (last.source === 'pane') {
      const pane = deps.pane();
      if (!pane?.screenshot) return { error: "The browser isn't open beside the chat." };
      try {
        const page = await pane.screenshot(FRAME_QUALITY);
        const fit = (w: number, h: number) => frameSize(w, h, { maxSide: FRAME_MAX_SIDE, minSide: FRAME_MIN_SIDE });
        const shot = await deps.downscale(page.jpeg, fit, FRAME_QUALITY);
        return { frame: shot.base64, width: shot.width, height: shot.height, bytes: Math.floor((shot.base64.length * 3) / 4), ms: deps.now() - started };
      } catch {
        return { error: "I couldn't capture the page." };
      }
    }
    if (deps.platform !== 'darwin') return notMac;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    if (!computer.permissions().screen) {
      if (!quiet) await deps.openPrivacy('screen');
      return { error: needsScreen(deps.appName) };
    }
    try {
      const answer = await computer.ops.observe({ window: true, elements: false, max_edge: FRAME_MAX_SIDE, target_app: last.app });
      const frame = answer.frame as { jpeg_b64?: string | null; width?: number; height?: number } | null | undefined;
      if (answer.frames_held) return { error: "A password field is on screen, so I won't look at it." };
      if (!frame?.jpeg_b64) return { error: "I couldn't capture the window." };
      return { frame: frame.jpeg_b64, width: frame.width, height: frame.height, bytes: Math.floor((frame.jpeg_b64.length * 3) / 4), ms: deps.now() - started };
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') {
        if (!quiet) await deps.openPrivacy('screen');
        return { error: needsScreen(deps.appName) };
      }
      return { error: "I couldn't capture the window." };
    }
  }

  /* The confirm pill for a risky step, beside the control when it has one:
     resolves with the person's answer there. A timeout or Esc is a no; with
     no pill to show (no widget), `shown` is false and the spoken yes alone decides. */
  async function confirm(summary: string, target = '', countdownS = CONFIRM_COUNTDOWN_S): Promise<{ approved: boolean; reason: string; shown: boolean }> {
    const computer = deps.platform === 'darwin' ? deps.computer() : null;
    if (!computer) return { approved: false, reason: 'no_widget', shown: false };
    const item = last?.source === 'app' && target ? last.ids.get(target) : undefined;
    const at = item && last?.source === 'app' ? { x: item.x, y: item.y, frame_seq: last.frame_seq } : null;
    try {
      const answer = await computer.ops.confirm({
        id: `voice-${deps.now().toString(36)}`, summary: clip(summary, 200) || 'Go ahead?', detail: '', target: at, countdown_s: Math.round(Math.min(MAX_VOICE_COUNTDOWN_S, Math.max(MIN_VOICE_COUNTDOWN_S, countdownS))),
      });
      const reason = String(answer.reason || '');
      return { approved: answer.approved === true, reason, shown: reason !== 'no_widget' };
    } catch {
      return { approved: false, reason: 'no_widget', shown: false };
    }
  }

  /* The server-side step loop (ENG-5770, one implementation on the server):
     the helper's raw /observe answer goes to /decide voice_step, which
     answers each call as a ready /act body. `observe` reads the app's table
     (frame: false) or its window (window: true); `actBody` runs a body on
     the last table read, with the same guard as `act`. */
  let lastTable: { app: string; table_id: string; items: Map<number, HelperItem> } | null = null;

  /** The helper's /observe answer for `app` ("" for the front app): its table, or with `window` its window's frame. */
  async function observe(app = '', window = false, quiet = false): Promise<{ observation?: Record<string, unknown>; error?: string }> {
    const gate = await ready();
    if ('error' in gate) return gate;
    if (window && !gate.computer.permissions().screen) {
      if (!quiet) await deps.openPrivacy('screen');
      return { error: needsScreen(deps.appName) };
    }
    const target = app || lastTable?.app || '';
    try {
      const answer = await gate.computer.ops.observe(window
        ? { window: true, elements: false, max_edge: FRAME_MAX_SIDE, ...(target ? { target_app: target } : {}) }
        : { frame: false, elements: true, ...(app ? { target_app: app } : {}) });
      const elements = answer.elements as { table_id?: string; app?: string; items?: HelperItem[] } | null | undefined;
      if (!window && elements?.table_id) {
        lastTable = { app: String(elements.app || app), table_id: elements.table_id, items: new Map((elements.items || []).map((i) => [i.n, i])) };
      }
      return { observation: answer };
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') {
        await deps.openPrivacy(window ? 'screen' : 'accessibility');
        return { error: window ? needsScreen(deps.appName) : needsAccessibility(deps.appName) };
      }
      return { error: window ? "I couldn't capture the window." : "I couldn't read the app's window." };
    }
  }

  /* The table item a command acts on: el_press by number, a click by the smallest box holding it. */
  function itemFor(command: Record<string, unknown>): HelperItem | undefined {
    if (!lastTable) return undefined;
    if (command.op === 'el_press' && typeof command.n === 'number') return lastTable.items.get(command.n);
    if (command.op === 'click' && typeof command.x === 'number' && typeof command.y === 'number') {
      const { x, y } = command as { x: number; y: number };
      const hits = [...lastTable.items.values()].filter((i) => (i.w ?? 0) > 0 && (i.h ?? 0) > 0
        && Math.abs(x - i.x) * 2 <= (i.w ?? 0) && Math.abs(y - i.y) * 2 <= (i.h ?? 0));
      return hits.sort((a, b) => (a.w ?? 0) * (a.h ?? 0) - (b.w ?? 0) * (b.h ?? 0))[0];
    }
    return undefined;
  }

  /** Runs an /act body (as /decide returned it) on the last table read: a risky press stops in a dry run and asks unless `confirmed`. */
  async function actBody(body: unknown, confirmed = false, ask: AskBefore = ASK_BEFORE_DEFAULTS): Promise<ActAnswer & { results?: unknown[] }> {
    const gate = await ready();
    if ('error' in gate) return gate;
    const given = (body && typeof body === 'object' ? body : {}) as { table_id?: unknown; commands?: unknown };
    if (!lastTable || given.table_id !== lastTable.table_id) return { error: 'The window changed before I could act.' };
    const commands = Array.isArray(given.commands) ? given.commands as Record<string, unknown>[] : [];
    for (const command of commands) {
      const item = command && typeof command === 'object' ? itemFor(command) : undefined;
      if (!item) continue;
      const stop = guard(axRole(item.role), clip(item.name, MAX_LABEL_CHARS), 'click', confirmed, ask);
      if (stop) return stop;
    }
    try {
      const answer = await gate.computer.ops.act(body);
      const results = (answer.results as { ok?: boolean; error?: string }[] | undefined) ?? [];
      const failed = results.find((r) => !r.ok);
      if (failed) {
        if (failed.error === 'permission_missing') { await deps.openPrivacy('accessibility'); return { error: needsAccessibility(deps.appName), results }; }
        return { error: actError(String(failed.error || '')), results };
      }
      return { ok: true, results };
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'bad_command') return { error: "That step wasn't one I can take." };
      return { error: "That didn't work." };
    }
  }

  /** Closes the pill: the person answered out loud. */
  function dismissConfirm(): { ok: boolean } {
    deps.computer()?.dismissConfirm();
    return { ok: true };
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

  return { read, act, capture, observe, actBody, confirm, dismissConfirm, record };
}

/** IPC.COMPUTER_NAV: `op` read | act | capture | observe | act_body | confirm | dismiss_confirm | record, for the app's own main frame only. */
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
        ask: askBeforeOf(given.ask),
      });
    }
    if (op === 'capture') return nav.capture(given.quiet === true);
    if (op === 'observe') return nav.observe(typeof given.app === 'string' ? given.app : '', given.window === true, given.quiet === true);
    if (op === 'act_body') return nav.actBody(given.body, given.confirmed === true, askBeforeOf(given.ask));
    if (op === 'confirm') {
      return nav.confirm(
        typeof given.summary === 'string' ? given.summary : '',
        typeof given.target === 'string' ? given.target : '',
        typeof given.countdown_s === 'number' && Number.isFinite(given.countdown_s) ? given.countdown_s : CONFIRM_COUNTDOWN_S,
      );
    }
    if (op === 'dismiss_confirm') return nav.dismissConfirm();
    if (op === 'record') return nav.record(given.step);
    return { error: `There is no operation ${String(op)}.` };
  });
}
