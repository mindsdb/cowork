/*
 * The v2 executor (ENG-5836 "2. World model and actions"): turns a catalog action into helper commands
 * the runtime steps, and checks before each one that the world still fits the one it was planned on.
 *
 * - `actionFits(action, planned, now)`: null when the step still fits, else why not. It's checked at the
 *   start (the runtime's precondition) and again before each command reaches the helper. A step aimed at
 *   an element needs the same element table, the element still there with the same label, and enabled.
 *   A step aimed at a window needs that window still in front, on the same desktop, showing the same page.
 * - `helperCommands(action)`: the helper's commands for the kinds it runs (contract v1.9), or null.
 * - `createExecutor(deps)`: the runtime's executor. Typing goes in chunks (a stop lands between them),
 *   a drag lets go on stop, a key press runs to its end.
 */
import type { ActionRun, RuntimeAction, SafePoints } from './voice-runtime';
import type { WorldSnapshot } from './voice-world';
import { sameStableTitle, terminalApp } from '../shared/computer-map';

/** Characters typed per chunk: a stop lands between chunks. */
export const TYPE_CHUNK = 24;

type Cmd = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The element a step aims at, in the table it was planned on. */
function plannedItem(n: number, planned: WorldSnapshot | null): Record<string, unknown> | null {
  if (!planned?.elements) return null;
  return planned.elements.items.find((i) => i.n === n) ?? null;
}

/** Whether a step only presses or types keys into the window in front (no element, no point). */
function keysOnly(action: RuntimeAction): boolean {
  if (action.kind === 'key.press' || action.kind === 'key.type' || action.kind === 'key.shortcut') return true;
  const commands = action.kind === 'helper.commands' && Array.isArray(action.args?.commands) ? (action.args.commands as Cmd[]) : [];
  return commands.length > 0 && commands.every((c) => c.op === 'press' || c.op === 'type');
}

/** Null when the step still fits the world now; else what changed (said back, never acted on). */
export function actionFits(action: RuntimeAction, planned: WorldSnapshot | null, now: WorldSnapshot, { started = false } = {}): string | null {
  if (!planned) return null;
  const target = action.target ?? {};
  const onScreen = action.lane !== 'bg';
  if (onScreen && planned.space !== null && now.space !== null && planned.space !== now.space) return 'another desktop is in front';
  // Between an action's own commands, its own effects change the window (an editor's title says "Edited", a
  // click opens a sheet): only what the person changes counts then, the desktop and the app in front.
  if (started) return onScreen && planned.front?.app && now.front?.app && now.front.app !== planned.front.app ? `${now.front.app} came to the front` : null;
  // Keys go to the front app: a step for another app waits for the plan to bring it up (app.front first).
  const app = typeof target.app === 'string' ? target.app : '';
  const keysToFront = /^(?:key|pointer|element|helper)\./.test(action.kind) || action.kind === 'app.hide' || action.kind === 'app.quit';
  if (onScreen && app && keysToFront && now.front?.app && now.front.app !== app) return `${now.front.app} is in front, not ${app}`;
  const n = elementOf(action, planned);
  const windowId = num(target.window_id) ?? (n !== null ? planned.elements?.window_id ?? planned.front?.window_id ?? null : null);
  if (windowId !== null) {
    if (!now.windows.some((w) => w.id === windowId) && now.windows.length) return 'the window was closed';
    if (onScreen && now.front?.window_id !== windowId) return now.front?.app && now.front.app !== planned.front?.app ? `${now.front.app} came to the front` : 'another window came to the front';
    // Same window, another page (a tab switch, a navigation): its elements are not the planned ones. A title whose
    // unread badge moved ("5 new items" to "6 new items") still shows the same page (the owner's simple-mode call: every
    // scroll in Slack failed as "the window changed").
    // Keys aimed at no element go to the window by its id and pid, whatever its title says (the owner's call: Return in
    // Terminal failed as stale, the program in it rewrote the title); and a terminal's title is never its content.
    const titleCounts = !keysOnly(action) && !terminalApp(now.front?.app ?? planned.front?.app);
    if (titleCounts && onScreen && planned.front?.window_id === windowId && !sameStableTitle(now.front?.window_title, planned.front?.window_title)) return 'the window shows something else now';
  }
  if (n !== null) {
    const tableId = String(target.table_id ?? planned.elements?.table_id ?? '');
    if (!now.elements || now.elements.table_id !== tableId) return 'the window was read again since';
    const item = now.elements.items.find((i) => i.n === n);
    if (!item) return 'what it aimed at is gone';
    const was = plannedItem(n, planned);
    const label = String(target.label ?? was?.name ?? '');
    if (label && String(item.name ?? '') !== label) return `it says "${String(item.name ?? '')}" now`;
    if (item.enabled === false) return 'it is disabled now';
    if (item.dialog && !was?.dialog) return 'a dialog opened';
  }
  return null;
}

const KEY_NAMES: Record<string, string[]> = {
  copy: ['cmd', 'c'], paste: ['cmd', 'v'], cut: ['cmd', 'x'], select_all: ['cmd', 'a'], undo: ['cmd', 'z'], save: ['cmd', 's'],
  new_tab: ['cmd', 't'], close_tab: ['cmd', 'w'], find: ['cmd', 'f'], back: ['cmd', '['], forward: ['cmd', ']'], escape: ['escape'], reload: ['cmd', 'r'], reopen_tab: ['cmd', 'shift', 't'], address_bar: ['cmd', 'l'],
};
const KEYS_WIN: Record<string, string> = { cmd: 'ctrl' };
/* The app's own "go to" box (ENG-5836, the owner's 18:33 call: the planner sent quick_switcher, the executor had no such
   key, and the goal fell to the step task's ladder): by the app in target.app. None for an app not listed: unsupported. */
const QUICK_SWITCHER: { app: RegExp; keys: string[] }[] = [
  { app: /\b(?:slack|discord)\b/i, keys: ['cmd', 'k'] },
  { app: /\b(?:microsoft )?teams\b/i, keys: ['cmd', 'g'] },
  { app: /\b(?:chrome|chromium|safari|firefox|edge|brave|arc|vivaldi|opera)\b/i, keys: ['cmd', 'l'] },
];
export function quickSwitcherKeys(app: string): string[] | null {
  return QUICK_SWITCHER.find((q) => q.app.test(app))?.keys ?? null;
}
// Where a PC's key isn't the Mac's with ctrl for cmd: a browser's back and forward.
const KEY_NAMES_WIN: Record<string, string[]> = { back: ['alt', 'left'], forward: ['alt', 'right'] };
// A browser tab's own steps (the catalog's tab.*), by the browser's keys.
/** Wheel lines in a page (about a screenful of a chat or a document), and the most one scroll sends. */
export const PAGE_TICKS = 12;
/** The helper's pixels per wheel line (EventPlanner.scrollPxPerLine in the helper). */
export const SCROLL_PX_PER_LINE = 40;
const MAX_SCROLL_TICKS = 600;
const TAB_KEYS: Record<string, string> = { 'tab.new': 'new_tab', 'tab.close': 'close_tab', 'tab.back': 'back', 'tab.forward': 'forward', 'tab.reopen': 'reopen_tab' };
/** The element a step means, by id or else by its label (and role) in the planned table. */
export function elementOf(action: RuntimeAction, planned: WorldSnapshot | null): number | null {
  const n = num(action.target?.element_id);
  if (n !== null) return n;
  const label = String(action.target?.label ?? '').trim().toLowerCase();
  if (!label || !planned?.elements) return null;
  const role = String(action.target?.role ?? '').toLowerCase();
  const hits = planned.elements.items.filter((i) => String(i.name ?? '').trim().toLowerCase() === label && (!role || String(i.role ?? '').toLowerCase() === role));
  // Two controls with the label: not this executor's guess (the resolver asks).
  return hits.length === 1 && typeof hits[0].n === 'number' ? hits[0].n : null;
}

/**
 * The helper's commands for an action (contract v1.9), or null when the helper doesn't run that kind.
 * `n`: the element, already resolved (elementOf). `win`: Windows key names (ctrl for cmd).
 */
export function helperCommands(action: RuntimeAction, { n = num(action.target?.element_id), win = false }: { n?: number | null; win?: boolean } = {}): Cmd[] | null {
  const a = action.args ?? {};
  const t = action.target ?? {};
  const p = t.point as { x?: number; y?: number } | undefined;
  const x = num(p?.x);
  const y = num(p?.y);
  const keys = (list: string[]) => (win ? list.map((k) => KEYS_WIN[k] ?? k) : list);
  const named = (name: string): Cmd[] | null => {
    if (name === 'quick_switcher') {
      const quick = quickSwitcherKeys(typeof t.app === 'string' ? t.app : typeof a.app === 'string' ? a.app : '');
      return quick ? [{ op: 'press', keys: keys(quick) }] : null;
    }
    return win && KEY_NAMES_WIN[name] ? [{ op: 'press', keys: KEY_NAMES_WIN[name] }] : KEY_NAMES[name] ? [{ op: 'press', keys: keys(KEY_NAMES[name]) }] : null;
  };
  switch (action.kind) {
    case 'pointer.move': case 'pointer.hover': return x !== null && y !== null ? [{ op: 'move', x, y }] : null;
    case 'pointer.click': {
      if (x === null || y === null) return n !== null && (a.button ?? 'left') === 'left' && (a.count ?? 1) === 1 ? [{ op: 'el_press', n }] : null;
      const button = ['left', 'right', 'middle'].includes(String(a.button)) ? a.button : 'left';
      const count = Math.min(3, Math.max(1, num(a.count) ?? 1));
      return [{ op: 'click', x, y, button, count }];
    }
    case 'pointer.drag': case 'pointer.drag_select': {
      const from = (a.from ?? p) as { x?: number; y?: number } | undefined;
      const to = a.to as { x?: number; y?: number } | undefined;
      const xs = [num(from?.x), num(from?.y), num(to?.x), num(to?.y)];
      return xs.every((v) => v !== null) ? [{ op: 'drag', x1: xs[0], y1: xs[1], x2: xs[2], y2: xs[3] }] : null;
    }
    case 'pointer.scroll': {
      // The catalog's amount is pages (a screenful each, draft.10's gather loop pages with amount 1); none is a nudge.
      const pages = num(a.amount);
      const amount = pages !== null && pages > 0 ? Math.min(MAX_SCROLL_TICKS, Math.round(pages * PAGE_TICKS)) : 3;
      const dir = String(a.direction ?? '');
      // The helper's scroll is in pixels, positive down and right (it makes them wheel lines, 40 px each, itself):
      // the amount in lines becomes pixels (live eval: lines sent as pixels, with the wheel's sign, scrolled one
      // line the wrong way).
      const dy = num(a.dy) ?? (dir === 'down' ? amount * SCROLL_PX_PER_LINE : dir === 'up' ? -amount * SCROLL_PX_PER_LINE : 0);
      const dx = num(a.dx) ?? (dir === 'right' ? amount * SCROLL_PX_PER_LINE : dir === 'left' ? -amount * SCROLL_PX_PER_LINE : 0);
      return [{ op: 'scroll', x: x ?? 0, y: y ?? 0, dx: Math.round(dx), dy: Math.round(dy) }];
    }
    case 'key.type': return typeof a.text === 'string' && a.text ? [{ op: 'type', text: a.text }] : null;
    case 'key.press': {
      const list = Array.isArray(a.keys) ? a.keys.map(String) : typeof a.combo === 'string' ? a.combo.split('+').map((k) => k.trim()).filter(Boolean) : [];
      return list.length && list.length <= 6 ? [{ op: 'press', keys: keys(list) }] : null;
    }
    case 'key.shortcut': return named(String(a.name));
    case 'tab.new': case 'tab.close': case 'tab.back': case 'tab.forward': case 'tab.reopen': return named(TAB_KEYS[action.kind]);
    case 'element.press': case 'element.toggle': return n !== null ? [{ op: 'el_press', n }] : null;
    case 'element.focus': return n !== null ? [{ op: 'el_focus', n }] : null;
    // Replaces what the field holds: focus, select all, then type (or delete, to clear).
    case 'element.type': case 'element.set': {
      const text = typeof a.text === 'string' ? a.text : null;
      // The bg lane's set (contract v1.11): by Accessibility alone, never the focus or keys.
      if (action.kind === 'element.set' && a.background === true) return n !== null && text ? [{ op: 'el_set', n, text }] : null;
      return n !== null && text ? [{ op: 'el_focus', n }, { op: 'press', keys: keys(['cmd', 'a']) }, { op: 'el_type', n, text }] : null;
    }
    case 'element.clear': return n !== null ? [{ op: 'el_focus', n }, { op: 'press', keys: keys(['cmd', 'a']) }, { op: 'press', keys: ['delete'] }] : null;
    // A step already in the helper's words (the step task's /act body, run by v2): each command checked as the helper checks it.
    case 'helper.commands': return Array.isArray(a.commands) && a.commands.length && a.commands.every((c) => c && typeof c === 'object' && typeof (c as Cmd).op === 'string') ? (a.commands as Cmd[]) : null;
    // With no element named: the front app's own keys (copy what's selected, paste where the caret is, its next window).
    case 'clip.copy': return n === null ? [{ op: 'press', keys: keys(['cmd', 'c']) }] : null;
    case 'clip.paste': return n === null ? [{ op: 'press', keys: keys(['cmd', 'v']) }] : null;
    case 'window.cycle': return win ? null : [{ op: 'press', keys: ['cmd', '`'] }];
    case 'menu.dismiss': return [{ op: 'press', keys: ['escape'] }];
    // The app's own keys on a Mac (Windows has no one key for these): the front app. (A window's own steps,
    // minimize included, go to main by the window's number: voice-main-kinds.ts.)
    // Quitting asks first: the plan marks it confirm (the catalog's ask_before).
    case 'app.hide': return win ? null : [{ op: 'press', keys: ['cmd', 'h'] }];
    case 'app.quit': return win ? null : [{ op: 'press', keys: ['cmd', 'q'] }];
    case 'system.wait': return [{ op: 'wait', ms: Math.round(Math.min(10_000, num(a.ms) ?? 500)) }];
    // Step mode named the app in args.name before it named it as the target (the live eval's real app): both read.
    case 'app.open': { const app = t.app ?? a.app ?? a.name; return typeof app === 'string' && app.trim() ? [{ op: 'open', target: app }] : null; }
    default: return null;
  }
}

/* What this executor runs (draft.11 given.capabilities): the planner plans nothing else. The helper's kinds above, main's
   (voice-main-kinds.ts), and the ones computer-nav's runActions does itself (desktops). Kept in step by a test. */
export const HELPER_KINDS = [
  'pointer.move', 'pointer.hover', 'pointer.click', 'pointer.drag', 'pointer.drag_select', 'pointer.scroll', 'key.type', 'key.press', 'key.shortcut',
  'tab.new', 'tab.close', 'tab.back', 'tab.forward', 'tab.reopen', 'element.press', 'element.toggle', 'element.focus', 'element.type', 'element.set',
  'element.clear', 'clip.copy', 'clip.paste', 'window.cycle', 'menu.dismiss', 'app.hide', 'app.quit', 'system.wait', 'app.open',
];
const MAC_ONLY_KINDS = new Set(['window.cycle', 'app.hide', 'app.quit']);
/** The executor's capabilities, for the planner: the kinds it runs and the key.shortcut names it knows. */
export function executorCapabilities(mainKinds: readonly string[], { win = false }: { win?: boolean } = {}): { kinds: string[]; keys: string[] } {
  const kinds = [...HELPER_KINDS.filter((k) => !(win && MAC_ONLY_KINDS.has(k))), ...mainKinds, 'desktop.create', 'desktop.remove'];
  return { kinds: [...new Set(kinds)].sort(), keys: [...Object.keys(KEY_NAMES), 'quick_switcher'].sort() };
}

/** How an action can be stopped, from its kind, when the plan didn't say. */
export function safePointsFor(action: RuntimeAction): SafePoints {
  if (action.safe_points) return action.safe_points;
  if (action.kind === 'key.type' || action.kind === 'element.type' || action.kind === 'element.set') return 'chunks';
  if (action.kind === 'helper.commands') {
    const ops = ((action.args?.commands as Cmd[] | undefined) ?? []).map((c) => c.op);
    if (ops.includes('drag')) return 'release';
    return ops.length > 1 || ops.some((o) => o === 'type' || o === 'el_type') ? 'chunks' : 'none';
  }
  if (action.kind.startsWith('pointer.drag')) return 'release';
  return 'none';
}

/** Splits typing into chunks (the last command's text), so a stop lands between them. */
export function chunked(commands: Cmd[]): Cmd[] {
  return commands.flatMap((c) => {
    if ((c.op !== 'type' && c.op !== 'el_type') || typeof c.text !== 'string' || c.text.length <= TYPE_CHUNK) return [c];
    const parts: Cmd[] = [];
    for (let i = 0; i < c.text.length; i += TYPE_CHUNK) {
      const text = c.text.slice(i, i + TYPE_CHUNK);
      // After the first chunk, the rest goes in at the caret: no select-all, no re-focus.
      parts.push(i === 0 ? { ...c, text } : { op: 'type', text });
    }
    return parts;
  });
}

export interface ExecutorDeps {
  act: (input: { table_id?: string; commands: Cmd[] }, action: RuntimeAction) => Promise<Record<string, unknown>>;
  /** The world now, and the one the action's plan was made on (by its plan_v / goal). */
  world: () => WorldSnapshot;
  plannedWorld: (action: RuntimeAction) => WorldSnapshot | null;
  /** After each command: read again (the world's invalidate). */
  changed?: () => void;
  /** Kinds main runs itself (a window raised, a desktop switched, a read): the step task's tools, as they are. */
  main?: (action: RuntimeAction) => Promise<{ ok?: boolean; error?: string }> | null;
  win?: boolean;
}

/** The runtime's executor: one helper command per tick, each checked against the world first. */
export function createExecutor(deps: ExecutorDeps) {
  return (action: RuntimeAction): ActionRun => {
    const planned = deps.plannedWorld(action);
    const commands = helperCommands(action, { n: elementOf(action, planned), win: deps.win });
    const viaMain = commands ? null : deps.main?.(action) ?? null;
    const queue = commands ? chunked(commands) : [];
    let inFlight: Promise<void> | null = null;
    let failed: string | null = commands || viaMain ? null : `I can't do ${action.kind} yet`;
    if (viaMain) {
      let settled = false;
      const run = viaMain.then((r) => { if (r.error || r.ok === false) failed = r.error || 'it did not go through'; }, (e: unknown) => { failed = String((e as Error)?.message ?? e); })
        .finally(() => { settled = true; deps.changed?.(); });
      return { prepare: () => run, step: () => (failed ? { failed } : { done: settled }) };
    }
    let sent = 0;
    const tableId = typeof action.target?.table_id === 'string' ? action.target.table_id : planned?.elements?.table_id;
    return {
      step: ({ stopping }) => {
        if (failed) return { failed };
        if (inFlight) return { progress: sent / Math.max(1, queue.length) };
        if (sent >= queue.length) return { done: true };
        // Stopping: nothing more goes to the helper; the runtime ends it at its safe point.
        if (stopping) return { progress: sent / queue.length };
        const why = actionFits(action, planned, deps.world(), { started: sent > 0 });
        if (why) { failed = why; return { failed }; }
        const cmd = queue[sent];
        inFlight = deps.act({ ...(tableId ? { table_id: tableId } : {}), commands: [cmd] }, action).then((answer) => {
          const r = (answer.results as { ok?: boolean; error?: string }[] | undefined)?.[0];
          if (!r?.ok) failed = String(r?.error || 'the step did not go through');
          sent += 1;
          deps.changed?.();
        }, (e: unknown) => { failed = String((e as Error)?.message ?? e); }).finally(() => { inFlight = null; });
        return { progress: sent / queue.length };
      },
    };
  };
}
