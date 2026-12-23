/*
 * computer-api.1: every action on the computer as a tool call over computer-map.1 (ENG-5836, the rebuild). Two
 * groups: GO-TO (get somewhere: an app, a desktop, a window, a menu item, a tab, a pane, a section, a dialog
 * dismissed, a scroll, a page) and DO (act once there: click, type, choose, toggle, copy, drag, keys). A call is
 * {tool, args, expect?, say?, why?}; its target is a map ref. Every call comes back as a CallResult: ok (it ran),
 * verified (its own effect shows in the map read after it), changed (the map is another), what changed, a line
 * that claims nothing beyond the read, and the new digest.
 *
 * Pure: the tool catalog, argument checks against a map, the safety guard (sends, deletes, quits and a terminal's
 * Return are asked first, with what they act on), the diff between two maps and each tool's verify rule.
 */
import { untilOf, type ReadItem, type ReadReached } from './computer-read';
import { findRef, sameStableTitle, type ComputerMap, type MapElement, type MapStructure, type MapWindow } from './computer-map';

export const COMPUTER_API_VERSION = 'computer-api.1';

export type ToolGroup = 'go_to' | 'do' | 'system' | 'read' | 'end';
export interface ToolSpec { name: string; group: ToolGroup; args: Record<string, ArgSpec>; describe: string }
export type ArgSpec = { type: 'ref'; of: ReadonlyArray<'app' | 'window' | 'desktop' | 'structure' | 'element' | 'menu'>; optional?: boolean; kinds?: readonly string[] }
  | { type: 'enum'; values: readonly string[]; optional?: boolean }
  | { type: 'text'; optional?: boolean; max?: number }
  | { type: 'number'; optional?: boolean }
  | { type: 'path'; optional?: boolean }
  | { type: 'call'; optional?: boolean }
  | { type: 'bool'; optional?: boolean }
  /** A list of short strings (an ask's options). */
  | { type: 'list'; optional?: boolean; most?: number }
  /** A resize by words: {direction: larger|smaller, amount: bit|some|lot}. */
  | { type: 'by'; optional?: boolean }
  /** Where a read stops: exactly one of {divider: text}, {count: whole number}, {edge: true}. */
  | { type: 'until'; optional?: boolean };

const W = { type: 'ref', of: ['window'] } as const;
const E = { type: 'ref', of: ['element'] } as const;
const EO = { type: 'ref', of: ['element'], optional: true } as const;
const AMOUNT = { type: 'enum', values: ['bit', 'some', 'lot'], optional: true } as const;

/** The tools, by name. */
export const TOOLS: readonly ToolSpec[] = [
  // GO-TO: the session.
  { name: 'app.open', group: 'go_to', args: { app: { type: 'text', max: 120 } }, describe: 'Open an app, or bring it to the front.' },
  { name: 'app.quit', group: 'go_to', args: { app: { type: 'ref', of: ['app'] } }, describe: 'Quit a running app (asked first).' },
  { name: 'app.hide', group: 'go_to', args: { app: { type: 'ref', of: ['app'] } }, describe: "Hide a running app's windows." },
  { name: 'desktop.list', group: 'go_to', args: {}, describe: 'The desktops and what is on each (already in the map).' },
  { name: 'desktop.create', group: 'go_to', args: {}, describe: 'Make a new desktop.' },
  { name: 'desktop.remove', group: 'go_to', args: { desktop: { type: 'ref', of: ['desktop'] } }, describe: 'Remove a desktop this app made.' },
  { name: 'desktop.switch', group: 'go_to', args: { desktop: { type: 'ref', of: ['desktop'] } }, describe: 'Go to another desktop.' },
  { name: 'window.focus', group: 'go_to', args: { window: W }, describe: 'Bring a window to the front, on whatever desktop it is.' },
  { name: 'window.minimize', group: 'go_to', args: { window: W }, describe: 'Minimize a window.' },
  { name: 'window.restore', group: 'go_to', args: { window: W }, describe: 'Restore a minimized window.' },
  { name: 'window.maximize', group: 'go_to', args: { window: W }, describe: 'Fill the screen with a window.' },
  { name: 'window.fullscreen', group: 'go_to', args: { window: W }, describe: 'Put a window in full screen.' },
  { name: 'window.close', group: 'go_to', args: { window: W }, describe: 'Close a window.' },
  { name: 'window.move', group: 'go_to', args: { window: W, x: { type: 'number' }, y: { type: 'number' } }, describe: 'Move a window.' },
  { name: 'window.resize', group: 'go_to', args: { window: W, w: { type: 'number', optional: true }, h: { type: 'number', optional: true }, by: { type: 'by', optional: true } }, describe: 'Resize a window: to w by h, or larger or smaller by a bit, some or a lot.' },
  { name: 'window.all_desktops', group: 'go_to', args: { window: W, on: { type: 'bool' } }, describe: 'Show a window on every desktop, or only on its own.' },
  { name: 'window.move_to_desktop', group: 'go_to', args: { window: W, desktop: { type: 'ref', of: ['desktop'] } }, describe: 'Move a window to another desktop.' },
  { name: 'window.tile', group: 'go_to', args: { window: W, side: { type: 'enum', values: ['left', 'right', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right', 'center'] } }, describe: 'Tile a window to a side.' },
  // GO-TO: in the window.
  { name: 'menu.select', group: 'go_to', args: { menu: { type: 'ref', of: ['menu'], optional: true }, path: { type: 'path', optional: true } }, describe: 'Choose a menu bar item by ref or path.' },
  { name: 'tab.select', group: 'go_to', args: { tab: { type: 'ref', of: ['structure'], kinds: ['tab'] } }, describe: 'Switch to a tab.' },
  { name: 'pane.focus', group: 'go_to', args: { pane: { type: 'ref', of: ['structure'], kinds: ['sidebar', 'pane', 'list', 'scroll_area', 'web_area'] } }, describe: 'Put the keyboard focus in a pane.' },
  { name: 'section.open', group: 'go_to', args: { section: { type: 'ref', of: ['element'] } }, describe: 'Open a sidebar or list item (a channel, a mailbox, a folder): checked by what the window then shows.' },
  { name: 'dialog.dismiss', group: 'go_to', args: { dialog: { type: 'ref', of: ['structure'], kinds: ['dialog'] }, button: EO }, describe: 'Close a dialog, with one of its buttons or Escape.' },
  { name: 'scroll', group: 'go_to', args: { area: { type: 'ref', of: ['structure'], kinds: ['sidebar', 'pane', 'list', 'scroll_area', 'web_area'] }, direction: { type: 'enum', values: ['up', 'down', 'left', 'right'] }, amount: { type: 'enum', values: ['bit', 'page', 'top', 'bottom'], optional: true } }, describe: 'Scroll an area.' },
  { name: 'browser.go', group: 'go_to', args: { url: { type: 'text', max: 2000 } }, describe: 'Open an address in the browser in front.' },
  { name: 'browser.back', group: 'go_to', args: {}, describe: 'Back a page.' },
  { name: 'browser.forward', group: 'go_to', args: {}, describe: 'Forward a page.' },
  { name: 'browser.refresh', group: 'go_to', args: {}, describe: 'Reload the page.' },
  // DO.
  { name: 'click', group: 'do', args: { element: E, how: { type: 'enum', values: ['click', 'double', 'right', 'hover'], optional: true } }, describe: 'Click an element.' },
  { name: 'press', group: 'do', args: { element: E }, describe: "Press an element (its accessibility action)." },
  { name: 'type', group: 'do', args: { element: EO, text: { type: 'text', max: 4000 } }, describe: 'Type text where the element is (or the focus).' },
  { name: 'replace', group: 'do', args: { element: E, text: { type: 'text', max: 4000 } }, describe: "Replace a field's text." },
  { name: 'clear', group: 'do', args: { element: E }, describe: 'Empty a field.' },
  { name: 'select', group: 'do', args: { element: E }, describe: 'Select a list item.' },
  { name: 'choose', group: 'do', args: { element: E, option: { type: 'text', max: 200 } }, describe: "Choose a pop-up's or a combo box's option." },
  { name: 'toggle', group: 'do', args: { element: E }, describe: 'Flip a checkbox or a switch.' },
  { name: 'set_value', group: 'do', args: { element: E, value: { type: 'text', max: 200 } }, describe: 'Set a slider or a stepper.' },
  { name: 'copy', group: 'do', args: { element: EO }, describe: "Copy an element's text (a link's address), or the selection." },
  { name: 'copy_link', group: 'do', args: { element: EO }, describe: "Copy an element's link, or the page's address." },
  { name: 'cut', group: 'do', args: { element: EO }, describe: 'Cut the selection.' },
  { name: 'paste', group: 'do', args: { element: EO }, describe: 'Paste.' },
  { name: 'select_all', group: 'do', args: { element: EO }, describe: 'Select all.' },
  { name: 'highlight', group: 'do', args: { element: E }, describe: "Select an element's text." },
  { name: 'drag', group: 'do', args: { element: E, to: { type: 'ref', of: ['element', 'structure'], optional: true }, direction: { type: 'enum', values: ['left', 'right', 'up', 'down'], optional: true }, amount: AMOUNT }, describe: 'Drag an element onto another, or a way by a bit, some or a lot (a divider).' },
  { name: 'key', group: 'do', args: { keys: { type: 'text', max: 40 } }, describe: 'Press keys ("cmd+k", "return").' },
  // SYSTEM.
  { name: 'system.volume', group: 'system', args: { level: { type: 'number', optional: true }, step: { type: 'enum', values: ['up', 'down'], optional: true }, mute: { type: 'bool', optional: true } }, describe: 'Set the volume (0-100), step it, or mute it: exactly one.' },
  { name: 'system.do_not_disturb', group: 'system', args: { on: { type: 'bool' } }, describe: 'Turn Do Not Disturb on or off.' },
  { name: 'system.screenshot', group: 'system', args: { to: { type: 'enum', values: ['clipboard', 'file'] }, window: { type: 'ref', of: ['window'], optional: true } }, describe: 'Take a screenshot of the screen (or a window on it), to the clipboard or a file.' },
  { name: 'notification.dismiss', group: 'system', args: { notification: { type: 'ref', of: ['structure'], kinds: ['notification'], optional: true }, all: { type: 'bool', optional: true } }, describe: 'Close a notification, the top one, or all of them.' },
  // READ (simple mode): what a list says, scrolled and collected by main, no model; its items go back in the history.
  { name: 'read', group: 'read', args: { ref: { type: 'ref', of: ['structure'], kinds: ['list', 'pane', 'scroll_area', 'web_area', 'sidebar'] }, direction: { type: 'enum', values: ['up', 'down', 'here'] }, until: { type: 'until', optional: true }, max_items: { type: 'number', optional: true }, max_ms: { type: 'number', optional: true } }, describe: 'Read what a list or pane says: here (what shows), or scrolling up or down until a date divider, a count of items, or its edge.' },
  { name: 'note', group: 'do', args: { text: { type: 'text', max: 500 } }, describe: 'Keep a fact across steps (nothing runs on screen).' },
  // END.
  { name: 'answer', group: 'end', args: { text: { type: 'text', max: 2000 } }, describe: "Answer the person's question from what was read; said as the run's last words." },
  { name: 'done', group: 'end', args: { evidence: { type: 'text', max: 80 }, say: { type: 'text', optional: true, max: 300 } }, describe: 'The goal is met: name the fact that shows it.' },
  { name: 'ask', group: 'end', args: { question: { type: 'text', max: 300 }, options: { type: 'list', optional: true, most: 12 }, confirm: { type: 'call', optional: true } }, describe: 'Ask the person.' },
  { name: 'fail', group: 'end', args: { why: { type: 'text', max: 300 } }, describe: "Say it can't be done, and why." },
];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
export const toolSpec = (name: string): ToolSpec | undefined => BY_NAME.get(name);

export interface ApiCall { tool: string; args?: Record<string, unknown>; expect?: string; say?: string; why?: string }
export interface MapChanges {
  title?: [string, string]; front_app?: [string, string]; focus?: string; value?: { ref: string; from: string; to: string };
  selected?: { ref: string; label: string }; dialog_opened?: string; dialog_closed?: string; scroll?: { area: string; first: string; last: string };
  /** Something new on screen: how many elements appeared, and the first one's words (search results, a reply). */
  content?: { added: number; first: string };
  desktop?: [string, string]; minimized?: string; restored?: string; fullscreen?: string; windows?: [number, number]; desktops?: [number, number]; running?: [number, number];
}
export interface CallResult {
  ok: boolean; verified: boolean; changed: boolean; changes?: MapChanges; error?: string; line: string; digest: string; answer?: string;
  /** A read's items (the person's content: to their planning model only, never logged), the dividers it passed, why it stopped. */
  items?: ReadItem[]; dividers?: string[]; reached?: ReadReached; cut?: boolean;
}

/** A desktop ref's desktop. */
export function desktopOf(m: ComputerMap, ref: string) { for (const d of m.displays) { const s = d.desktops.find((x) => x.id === ref); if (s) return s; } return null; }

/** The arguments a call names, checked against the map; {error} names what is wrong. */
export function checkCall(call: ApiCall, m: ComputerMap): { error: string } | null {
  const spec = toolSpec(String(call?.tool ?? ''));
  if (!spec) return { error: `There's no tool ${String(call?.tool ?? '')}.` };
  const args = call.args ?? {};
  for (const [name, a] of Object.entries(spec.args)) {
    const v = args[name];
    if (v === undefined || v === null || v === '') { if (!a.optional) return { error: `${spec.name} needs ${name}.` }; continue; }
    if (a.type === 'text' && (typeof v !== 'string' || v.length > (a.max ?? 4000))) return { error: `${spec.name}: ${name} must be text.` };
    if (a.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return { error: `${spec.name}: ${name} must be a number.` };
    if (a.type === 'enum' && !a.values.includes(String(v))) return { error: `${spec.name}: ${name} is one of ${a.values.join(', ')}.` };
    if (a.type === 'path' && (!Array.isArray(v) || !v.length || v.some((p) => typeof p !== 'string'))) return { error: `${spec.name}: ${name} is a list of menu titles.` };
    if (a.type === 'bool' && typeof v !== 'boolean') return { error: `${spec.name}: ${name} is true or false.` };
    if (a.type === 'list' && (!Array.isArray(v) || v.length > (a.most ?? 12) || v.some((p) => typeof p !== 'string' || p.length > 200))) return { error: `${spec.name}: ${name} is a short list of words.` };
    if (a.type === 'until' && !untilOf(v)) return { error: `${spec.name}: ${name} is one of {divider: text}, {count: number}, {edge: true}.` };
    if (a.type === 'by') {
      const by = v as { direction?: unknown; amount?: unknown };
      if (typeof v !== 'object' || !['larger', 'smaller'].includes(String(by.direction)) || !['bit', 'some', 'lot'].includes(String(by.amount))) return { error: `${spec.name}: ${name} is {direction: larger or smaller, amount: bit, some or lot}.` };
    }
    if (a.type === 'ref') {
      const ref = String(v);
      const ok = a.of.some((of) => {
        if (of === 'desktop') return Boolean(desktopOf(m, ref));
        const hit = findRef(m, ref);
        if (!hit) return false;
        if (of === 'structure') return Boolean(hit.structure) && (!a.kinds || a.kinds.includes(hit.structure!.kind));
        if (of === 'window') return Boolean(hit.window);
        if (of === 'app') return Boolean(hit.app) && !hit.window;
        return Boolean(hit[of]);
      });
      if (!ok) return { error: `No ${a.of.join(' or ')} ${ref} on screen now.` };
    }
  }
  if (spec.name === 'menu.select' && !args.menu && !args.path) return { error: 'menu.select needs menu or path.' };
  const given = (k: string) => args[k] !== undefined && args[k] !== null && args[k] !== '';
  if (spec.name === 'system.volume' && ['level', 'step', 'mute'].filter(given).length !== 1) return { error: 'system.volume takes exactly one of level, step or mute.' };
  if (spec.name === 'system.volume' && given('level') && (Number(args.level) < 0 || Number(args.level) > 100)) return { error: 'system.volume: level is 0 to 100.' };
  if (spec.name === 'window.resize' && !given('by') && !(given('w') && given('h'))) return { error: 'window.resize needs w and h, or by.' };
  if (spec.name === 'drag' && !given('to') && !given('direction')) return { error: 'drag needs to, or a direction.' };
  if (spec.name === 'read' && args.direction !== 'here' && !given('until')) return { error: 'read up or down needs until.' };
  return null;
}

/**
 * The guard's words, one list for both sides (cowork-server's voice_computer tests the same list; its copy is
 * computer_api.json's guard_words): a label that starts with one of them, as whole words, sends, deletes, spends, or
 * commits a form.
 */
/**
 * How far a divider goes when the words say only a way and an amount ("make the sidebar a bit wider"): a share of the
 * pane it splits, along the way it moves. Both executors (the step path's pointer.drag, computer-api.1's drag) use it.
 */
export const DRAG_SHARE: Readonly<Record<'bit' | 'some' | 'lot', number>> = { bit: 0.05, some: 0.15, lot: 0.3 };
export const dragShare = (amount: unknown): number => DRAG_SHARE[String(amount) as keyof typeof DRAG_SHARE] ?? DRAG_SHARE.some;

export const GUARD_WORDS = {
  sends: ['send', 'send now', 'post', 'submit', 'reply', 'reply all', 'publish', 'share', 'enviar', 'envía', 'envia', 'publicar'],
  deletes: ['delete', 'remove', 'trash', 'move to trash', 'empty trash', 'discard', 'erase', "don't save", 'dont save', 'leave', 'leave channel', 'archive', 'eliminar', 'borrar'],
  spends: ['pay', 'buy', 'book', 'purchase', 'place order', 'confirm purchase', 'confirm payment', 'confirm booking'],
  commits: ['save', 'done', 'update', 'create', 'ok', 'guardar', 'listo', 'hecho', 'actualizar', 'crear', 'aceptar'],
} as const;
/** A label that starts with one of the words, word-bounded (Unicode letters), case aside. */
export function startsWithWord(words: readonly string[]): RegExp {
  const alts = [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  return new RegExp(`^[^\\p{L}\\p{N}]*(?:${alts.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
}
const REPLY_ONLY = /^[^\p{L}\p{N}]*(?:reply(?:\s+all)?|responder(?:\s+a\s+todos)?)[^\p{L}\p{N}]*$/iu;
const foldTitle = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
const RISKY = startsWithWord([...GUARD_WORDS.sends, ...GUARD_WORDS.deletes, ...GUARD_WORDS.spends]);
const TERMINALS = /^(?:terminal|iterm2?|warp|alacritty|kitty|hyper|windows terminal|powershell|command prompt|wezterm|ghostty)$/i;
const CHAT = /^(?:slack|messages|microsoft teams|teams|discord|whatsapp|telegram|signal|mail|microsoft outlook|outlook)$/i;
// The same apps in a browser tab, by the window's title (the --via-api live run sent Return in a web terminal and a
// web chat unasked: the front app was the browser).
const TERMINAL_TITLE = /(?:^|[\s—–-])(?:zsh|bash|fish|pwsh|powershell|cmd)(?:[\s—–-]|$)|\bterminal\b|\bshell\b/i;
const CHAT_TITLE = /\b(?:slack|teams|discord|whatsapp|telegram|signal|messenger|gmail|outlook|mail|chat|inbox)\b/i;
const TEXTY = new Set(['textfield', 'textarea', 'searchfield', 'combobox']);

export const frontApp = (m: ComputerMap) => m.apps.find((a) => a.front) ?? null;
const element = (m: ComputerMap, ref: unknown): MapElement | undefined => (typeof ref === 'string' ? findRef(m, ref)?.element : undefined);
const foldWords = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The main pane's identity: its first heading, else its first list's first item ('' without a main pane). */
export function mainIdentity(m: ComputerMap): string {
  const w = m.window;
  const main = w?.structure.find((s) => s.name === 'main');
  if (!w || !main) return '';
  const parent = new Map(w.structure.map((s) => [s.ref, s.parent]));
  const within = (ref: string | null, top: string) => { for (let r = ref, i = 0; r && i < 20; r = parent.get(r) ?? null, i += 1) if (r === top) return true; return false; };
  const heading = w.elements.find((x) => x.role === 'heading' && x.label && within(x.in, main.ref));
  if (heading) return heading.label;
  const list = w.structure.find((s) => s.kind === 'list' && within(s.ref, main.ref));
  return (list && w.elements.find((x) => x.label && within(x.in, list.ref))?.label) || '';
}
const clip = (v: unknown, n: number) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/**
 * The guard: a call that sends, posts, deletes, quits or runs is asked about first, with what it acts on; null for
 * any other. The question is said as is; the call runs only after a yes.
 */
const SAVES = startsWithWord(GUARD_WORDS.commits);
const GUEST_WORDS = /guests|attendees|invitees|participants|invitados|asistentes|participantes/iu;
const RECIPIENT_FIELD = /^(?:to|cc|bcc|para)\b|recipients|destinatarios/iu;
const INVITE_DIALOG = /send invit|invitations|send updates|notify guests|email guests|enviar invitaci|notificar a los invitados/iu;
const LISTED = new Set(['row', 'cell', 'statictext', 'token', 'listitem']);

/**
 * Who a save sends to, as cowork-server's guard reads it (#1485): {names, invites}. Names come from a guests field's
 * value ("Add guests" counts), a To/Cc/Bcc/Para or recipients field, and the rows, cells, text, tokens or list items
 * inside a structure named for guests (not Add/Remove/Invite/Search). Values split on , ; and newlines; an entry that
 * starts with a digit is dropped ("to 3:30 PM" is not a person). `invites`: guests, or an invite dialog, rather than
 * a To-only form.
 */
export function guestsOf(m: ComputerMap): { names: string[]; invites: boolean; dialog: boolean } {
  const els = m.window?.elements ?? [];
  const names: string[] = [];
  let invites = false;
  const add = (v: string) => { for (const x of v.split(/[,;\n]/).map((y) => y.trim()).filter((y) => y && !/^\d/.test(y))) if (!names.includes(x)) names.push(clip(x, 60)); };
  for (const e of els) {
    if (!TEXTY.has(e.role) && e.role !== 'token') continue;
    const v = String(e.value ?? '').trim();
    if (GUEST_WORDS.test(e.label)) { invites = true; if (v) add(v); } else if (RECIPIENT_FIELD.test(e.label.trim()) && v) add(v);
  }
  const guestAreas = new Set((m.window?.structure ?? []).filter((s) => GUEST_WORDS.test(s.label)).map((s) => s.ref));
  for (const e of els) {
    if (!e.in || !guestAreas.has(e.in) || !LISTED.has(e.role)) continue;
    const text = (e.label || String(e.value ?? '')).trim();
    if (text && !/^(?:add|remove|invite|search)\b/i.test(text)) { invites = true; add(text); }
  }
  // An event editor whose guests are listed as text after a Guests group (no structure of their own).
  const at = els.findIndex((e) => GUEST_WORDS.test(e.label) && !TEXTY.has(e.role));
  if (at >= 0) {
    for (const e of els.slice(at + 1)) {
      if (TEXTY.has(e.role) || e.role === 'button') break;
      const text = (e.label || String(e.value ?? '')).trim();
      if (LISTED.has(e.role) && text && !/^(?:add|remove|invite|search)\b/i.test(text)) { invites = true; add(text); }
    }
  }
  const dialog = (m.window?.structure ?? []).some((s) => s.kind === 'dialog' && (INVITE_DIALOG.test(s.label) || els.some((e) => e.in === s.ref && INVITE_DIALOG.test(`${e.label} ${e.value ?? ''}`))));
  if (!names.length) invites = false;
  return { names, invites: invites || dialog, dialog };
}

const andList = (xs: string[]) => {
  const shown = xs.length > 5 ? xs.slice(0, 3) : xs;
  const more = xs.length - shown.length;
  if (more) return `${shown.join(', ')} and ${more} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
};

/** The save guard's question, as the server words it; null when the save sends to no one. */
function saveQuestion(label: string, m: ComputerMap): string | null {
  const g = guestsOf(m);
  if (!g.names.length && !g.dialog) return null;
  const what = g.invites ? 'send invites' : 'send it';
  return `${clip(label, 60)} and ${what}${g.names.length ? ` to ${andList(g.names)}` : ''}? Say yes to go ahead.`;
}

/** Roles where an empty field's Return sends nothing typed, and controls where Return presses the control. */
const KNOWN_ONE_LINE = new Set(['textfield', 'searchfield', 'combobox']);
const CONTROLS = new Set(['button', 'checkbox', 'radiobutton', 'popupbutton', 'popup', 'menuitem', 'link', 'tab', 'row', 'disclosure', 'slider', 'incrementor']);
const SEARCHY = /^(?:search|find)\b|\b(?:search|find)$/i;
const ADDRESS = /^(?:address(?: and search)? bar|location|url|address)$/i;
const CELLISH = /^(?:name box|[a-z]{1,3}\d{1,7})$/i;

/**
 * Where Return after typed text only searches or moves on: a search field, the browser's address bar, a spreadsheet
 * cell or its name box, or a single-line field in a form that sends to no one (no send/post/submit button, no
 * recipients). Text areas, composers, web areas and unknown roles are not.
 */
export function returnOnlyMovesOn(f: MapElement, m: ComputerMap): boolean {
  const label = f.label.trim();
  if (f.role === 'searchfield' || f.role === 'searchbox' || SEARCHY.test(label)) return true;
  if (ADDRESS.test(label)) return true;
  if (f.role === 'cell' || CELLISH.test(label)) return true;
  if (f.role !== 'textfield') return false;
  const els = m.window?.elements ?? [];
  return !els.some((e) => e.role === 'button' && RISKY.test(clip(e.label, 60))) && !guestsOf(m).names.length;
}

export function guardQuestion(call: ApiCall, m: ComputerMap, { lastTyped = '', lastField = '' }: { lastTyped?: string; lastField?: string } = {}): string | null {
  const args = call.args ?? {};
  const app = frontApp(m)?.name ?? '';
  const draft = () => (m.window?.elements ?? []).find((e) => TEXTY.has(e.role) && e.value && (e.focused || /message|reply|body|compose|chat|write/i.test(e.label)))?.value;
  if (call.tool === 'click' || call.tool === 'press' || call.tool === 'dialog.dismiss') {
    const e = element(m, call.tool === 'dialog.dismiss' ? args.button : args.element);
    // Saving an event or a form with guests or recipients sends it to them (the per-tool live run clicked Save on an
    // event with a guest without asking): asked first, with who it goes to. Before the send/delete label guard, as
    // the server's.
    const saving = e && (SAVES.test(clip(e.label, 60)) || RISKY.test(clip(e.label, 60))) ? saveQuestion(e.label, m) : null;
    if (saving) return saving;
    if (!e || !RISKY.test(clip(e.label, 60))) return null;
    const reply = REPLY_ONLY.test(clip(e.label, 60));
    const text = draft() || (reply ? lastTyped.trim() : '');
    // Reply (or Reply all) with nothing written yet only opens the reply box (the live run asked before Gmail's
    // Reply): it sends only what is written in it, and then it asks.
    // A draft the map can't read (a web composer) is the text this run last typed, as the server reads it.
    if (reply && !text) return null;
    return `${clip(e.label, 60)}${text ? ` "${clip(text, 120)}"` : ''}${app ? ` in ${app}` : ''}? Say yes to go ahead.`;
  }
  if (call.tool === 'menu.select') {
    const path = findRef(m, String(args.menu ?? ''))?.menu?.path ?? (Array.isArray(args.path) ? args.path.map(String) : []);
    const last = path.at(-1) ?? '';
    if (SAVES.test(last) || RISKY.test(last)) { const q = saveQuestion(last, m); if (q) return q; }
  }
  if (call.tool === 'key' && /^(?:cmd|command|⌘)\s*\+\s*s$/i.test(String(args.keys ?? '').trim())) {
    const q = saveQuestion('Save', m);
    if (q) return q;
  }
  // Return, and cmd/ctrl+Return (a send in many composers), as the server's guard reads them.
  if (call.tool === 'key' && /^(?:(?:cmd|command|ctrl|control|⌘)\s*\+\s*)?(?:return|enter)$/i.test(String(args.keys ?? '').trim())) {
    // The field Return lands in: the focused one, else (a page whose focus doesn't read) the one this run just typed
    // into.
    const focused = (m.window?.elements ?? []).find((e) => e.focused) ?? (lastField ? element(m, lastField) : undefined);
    const title = m.window?.title ?? '';
    const inTerminal = TERMINALS.test(app) || TERMINAL_TITLE.test(title);
    const inChat = CHAT.test(app) || CHAT_TITLE.test(title);
    // Named by the app, or by the page when only its title says what it is.
    // The page's own title, without the browser's name the window adds.
    const page = app && title.endsWith(app) ? title.slice(0, -app.length).replace(/\s+[-–—]\s*$/u, '') : title;
    const where = (byApp: boolean) => (byApp || !page ? app : clip(page, 60));
    // A terminal's line can live outside its input: then the text this run last typed, as the server reads it.
    const line = String(focused?.value ?? '').trim() || lastTyped.trim();
    // Worded as the current path asks it ('Send "<text>" to the terminal?'), and where when it's a page.
    if (inTerminal) return `Send${line ? ` "${clip(line, 120)}"` : ' that'} to the terminal${TERMINALS.test(app) ? '' : ` in ${where(false)}`}? Say yes to go ahead.`;
    const typed = focused ? String(focused.value ?? '').trim() : '';
    // A chat's or a mailbox's own search box (or the address bar) only searches: its Return is no send (the per-tool
    // live run asked 'Send "budget"' for Slack's search). A plain field there may still be the composer: it asks.
    const searchOnly = !!focused && (focused.role === 'searchfield' || focused.role === 'searchbox' || SEARCHY.test(focused.label.trim()) || ADDRESS.test(focused.label.trim()));
    if (typed && inChat && !searchOnly) return `Send "${clip(typed, 120)}" in ${where(CHAT.test(app))}? Say yes to go ahead.`;
    // Default safe: Return asks unless the field is plainly one where Return only searches or moves on. Title words
    // are only an extra signal: the next web terminal or chat will have another name. A text area, or a field of a
    // role not known here, asks even when it reads empty (a web terminal keeps its line outside its input), and so
    // does a page whose focus can't be read.
    const generic = () => `Press Return${typed ? ` with "${clip(typed, 120)}"` : ''} in ${where(false)}? It may send or run it. Say yes to go ahead.`;
    if (!focused) return (m.window?.structure ?? []).some((x) => x.kind === 'web_area') ? generic() : null;
    if (returnOnlyMovesOn(focused, m)) return null;
    if (KNOWN_ONE_LINE.has(focused.role) && !typed) return null;
    if (CONTROLS.has(focused.role)) return null;
    return generic();
  }
  if (call.tool === 'app.quit') {
    const hit = typeof args.app === 'string' ? findRef(m, args.app)?.app : null;
    return `Quit ${hit?.name ?? 'that app'}? Unsaved work there may be lost. Say yes to go ahead.`;
  }
  if (call.tool === 'desktop.remove') return 'Remove that desktop? Its windows move to another. Say yes to go ahead.';
  return null;
}

const allWindows = (m: ComputerMap): MapWindow[] => m.apps.flatMap((a) => a.windows);
const currentDesktop = (m: ComputerMap) => m.displays.flatMap((d) => d.desktops).find((s) => s.current)?.id ?? '';

/** What changed between two maps (the same RefTable's refs). */
export function diffMaps(a: ComputerMap, b: ComputerMap): MapChanges {
  const c: MapChanges = {};
  const fa = frontApp(a)?.name ?? '';
  const fb = frontApp(b)?.name ?? '';
  if (fa !== fb) c.front_app = [fa, fb];
  const ta = a.window?.title ?? '';
  const tb = b.window?.title ?? '';
  // A title that only moved its unread badge ("5 new items", "(3)") shows the same thing: no change (the owner's
  // simple-mode call).
  if (!sameStableTitle(ta, tb) || (a.focus.window ?? '') !== (b.focus.window ?? '')) c.title = [ta, tb];
  const foc = (m: ComputerMap) => m.window?.elements.find((e) => e.focused)?.ref ?? '';
  if (foc(a) !== foc(b) && foc(b)) c.focus = foc(b);
  const before = new Map((a.window?.elements ?? []).map((e) => [e.ref, e]));
  for (const e of b.window?.elements ?? []) {
    const was = before.get(e.ref);
    if (!c.value && was && (was.value ?? '') !== (e.value ?? '') && TEXTY.has(e.role)) c.value = { ref: e.ref, from: was.value ?? '', to: e.value ?? '' };
    if (!c.selected && e.selected && was && !was.selected) c.selected = { ref: e.ref, label: e.label };
  }
  // Elements that weren't there (refs follow an element across reads): the first with words names what appeared.
  const added = (b.window?.elements ?? []).filter((e) => !before.has(e.ref) && (e.label || e.value));
  if (added.length) c.content = { added: added.length, first: clip(added[0]!.label || added[0]!.value, 80) };
  const sa = new Map((a.window?.structure ?? []).map((s) => [s.ref, s]));
  for (const s of b.window?.structure ?? []) {
    const was = sa.get(s.ref);
    if (!c.selected && s.kind === 'tab' && s.selected && was && !was.selected) c.selected = { ref: s.ref, label: s.label };
    if (!c.scroll && s.scroll && was?.scroll && (s.scroll.first !== was.scroll.first || s.scroll.last !== was.scroll.last)) c.scroll = { area: s.ref, first: s.scroll.first, last: s.scroll.last };
  }
  const dialogs = (m: ComputerMap) => (m.window?.structure ?? []).filter((s) => s.kind === 'dialog');
  const opened = dialogs(b).find((d) => !dialogs(a).some((x) => x.ref === d.ref));
  const closed = dialogs(a).find((d) => !dialogs(b).some((x) => x.ref === d.ref));
  if (opened) c.dialog_opened = opened.label || opened.ref;
  if (closed) c.dialog_closed = closed.label || closed.ref;
  const da = currentDesktop(a);
  const db = currentDesktop(b);
  if (da !== db) c.desktop = [da, db];
  const wa = new Map(allWindows(a).map((w) => [w.ref, w]));
  for (const w of allWindows(b)) {
    const was = wa.get(w.ref);
    if (was && !was.minimized && w.minimized) c.minimized = w.ref;
    if (was && was.minimized && !w.minimized) c.restored = w.ref;
    if (was && !was.fullscreen && w.fullscreen) c.fullscreen = w.ref;
  }
  if (allWindows(a).length !== allWindows(b).length) c.windows = [allWindows(a).length, allWindows(b).length];
  const ds = (m: ComputerMap) => m.displays.reduce((n, d) => n + d.desktops.length, 0);
  if (ds(a) !== ds(b)) c.desktops = [ds(a), ds(b)];
  if (a.apps.length !== b.apps.length) c.running = [a.apps.length, b.apps.length];
  return c;
}

const windowOf = (m: ComputerMap, ref: unknown) => (typeof ref === 'string' ? findRef(m, ref)?.window ?? null : null);
const structureOf = (m: ComputerMap, ref: unknown): MapStructure | null => (typeof ref === 'string' ? findRef(m, ref)?.structure ?? null : null);

/**
 * Whether a call's own effect shows in the map after it, and a line that says what shows. `ran`: it was sent and
 * every helper command came back done.
 */
export function verifyCall(call: ApiCall, before: ComputerMap, after: ComputerMap, ran: { ok: boolean; error?: string }): CallResult {
  const c = diffMaps(before, after);
  const changed = after.digest !== before.digest;
  const base = { changed, ...(Object.keys(c).length ? { changes: c } : {}), digest: after.digest };
  if (!ran.ok) return { ok: false, verified: false, ...base, error: ran.error ?? "It didn't run.", line: `That didn't run: ${ran.error ?? 'no answer'}.` };
  const args = call.args ?? {};
  const say = (verified: boolean, yes: string, no: string): CallResult => ({ ok: true, verified, ...base, line: verified ? yes : no });
  const fb = frontApp(after);
  switch (call.tool) {
    case 'app.open': {
      const want = String(args.app ?? '').toLowerCase();
      const v = Boolean(fb && (fb.name.toLowerCase().includes(want) || want.includes(fb.name.toLowerCase())));
      return say(v, `${fb?.name} is in front.`, `${fb?.name ?? 'Something else'} is in front, not ${args.app}.`);
    }
    case 'app.quit': { const app = findRef(before, String(args.app))?.app; const gone = !after.apps.some((a) => a.ref === app?.ref); return say(gone, `${app?.name} quit.`, `${app?.name} is still running.`); }
    case 'app.hide': { const app = after.apps.find((a) => a.ref === args.app); return say(Boolean(app?.hidden), `${app?.name} is hidden.`, `${app?.name ?? 'It'} isn't hidden.`); }
    case 'desktop.list': return say(true, `${after.displays.reduce((n, d) => n + d.desktops.length, 0)} desktops.`, '');
    case 'desktop.create': return say(Boolean(c.desktops && c.desktops[1] > c.desktops[0]), 'A new desktop is made.', 'No new desktop shows.');
    case 'desktop.remove': return say(Boolean(c.desktops && c.desktops[1] < c.desktops[0]), 'That desktop is gone.', 'That desktop is still there.');
    case 'desktop.switch': return say(currentDesktop(after) === args.desktop, `Now on desktop ${desktopOf(after, String(args.desktop))?.index ?? ''}.`.replace(' .', '.'), 'Still on the same desktop.');
    case 'window.focus': { const w = windowOf(after, args.window); return say(after.focus.window === args.window, `${w?.title || 'That window'} is in front.`, `${after.window?.title || fb?.name || 'Another window'} is in front instead.`); }
    case 'window.minimize': return say(Boolean(windowOf(after, args.window)?.minimized), 'Minimized.', "It isn't minimized.");
    case 'window.restore': { const w = windowOf(after, args.window); return say(Boolean(w && !w.minimized), 'Restored.', 'It is still minimized.'); }
    case 'window.fullscreen': return say(Boolean(windowOf(after, args.window)?.fullscreen), 'In full screen.', "It isn't in full screen.");
    case 'window.close': return say(!windowOf(after, args.window), 'Closed.', 'The window is still open.');
    case 'window.maximize': case 'window.move': case 'window.resize': case 'window.tile': {
      const a = windowOf(before, args.window)?.frame;
      const b = windowOf(after, args.window)?.frame;
      const v = Boolean(a && b && a.join() !== b.join());
      return say(v, `The window is at ${b?.join(', ')}.`, "The window didn't move.");
    }
    case 'window.move_to_desktop': { const w = windowOf(after, args.window); return say(w?.desktop === args.desktop, `Moved to desktop ${desktopOf(after, String(args.desktop))?.index ?? ''}.`, "It didn't move to that desktop."); }
    case 'menu.select': return say(changed, 'Chosen; the window changed.', 'Chosen, but nothing on screen changed.');
    case 'tab.select': {
      // A browser's tab shows as the window's title (its tab strip may not mark the selected one): either counts.
      const t = structureOf(after, args.tab) ?? structureOf(before, args.tab);
      const label = foldTitle(t?.label ?? '');
      const titled = Boolean(label && foldTitle(after.window?.title ?? '').startsWith(label) && !sameStableTitle(before.window?.title, after.window?.title));
      return say(Boolean(structureOf(after, args.tab)?.selected) || titled, `The ${t?.label} tab is showing.`, "That tab isn't showing.");
    }
    case 'pane.focus': { const p = String(args.pane); const f = after.window?.elements.find((e) => e.focused); const v = Boolean(f && (f.in === p || after.window?.structure.find((s) => s.ref === f.in)?.parent === p)); return say(v, 'The focus is in that pane.', 'The focus is elsewhere.'); }
    case 'section.open': {
      // Opened means the window shows it: its title changed (or another window), never a highlight alone.
      // A web app's page often keeps its title: then the main pane's own identity (its heading, else its list's first
      // item) must have changed to the one asked for. Focus or scroll moving never counts (the 11:08 call's "opened").
      const e = element(before, args.section);
      const was = mainIdentity(before);
      const now = mainIdentity(after);
      const want = foldWords(e?.label ?? '');
      // A title that really changed (not only the focused window's ref), another app, or the main pane now showing
      // the one asked for; said by what shows it.
      const retitled = Boolean(c.title && !sameStableTitle(c.title[0], c.title[1]));
      const byPane = Boolean(want && now !== was && foldWords(now).includes(want));
      const v = retitled || Boolean(c.front_app) || byPane;
      return say(v, `Now in ${byPane && !retitled ? clip(now, 80) : after.window?.title || fb?.name}.`, `I selected ${e?.label ?? 'it'}, but it didn't open: the window still shows ${after.window?.title || 'the same'}.`);
    }
    case 'dialog.dismiss': return say(Boolean(c.dialog_closed), 'The dialog closed.', 'The dialog is still open.');
    case 'scroll': return say(Boolean(c.scroll), `Now showing "${c.scroll?.first}" to "${c.scroll?.last}".`, 'Nothing moved: that may be the end.');
    case 'browser.go': case 'browser.back': case 'browser.forward': return say(Boolean(c.title), `Now on ${after.window?.title}.`, 'The page looks the same.');
    case 'browser.refresh': return say(true, 'Reloaded.', '');
    default: return verifyDo(call, before, after, c, base);
  }
}

/** What a step's map change shows, in words ('' when nothing that can be named changed). */
export function changeWords(c: MapChanges, after: ComputerMap): string {
  const label = (ref: string) => (after.window?.elements ?? []).find((e) => e.ref === ref)?.label || 'a field';
  const parts: string[] = [];
  if (c.front_app) parts.push(`${c.front_app[1]} is in front`);
  else if (c.title) parts.push(`the window now shows ${clip(c.title[1], 80)}`);
  if (c.dialog_opened) parts.push(`${clip(c.dialog_opened, 60)} opened`);
  if (c.dialog_closed) parts.push('the dialog closed');
  if (c.value) parts.push(`${clip(label(c.value.ref), 40)} says "${clip(c.value.to, 60)}"`);
  if (c.selected) parts.push(`${clip(c.selected.label, 60)} is selected`);
  if (c.windows) parts.push(c.windows[1] > c.windows[0] ? 'a window opened' : 'a window closed');
  if (c.content && !c.title && !c.dialog_opened) parts.push(`${c.content.added === 1 ? 'new on screen' : `${c.content.added} new things on screen, first`}: "${c.content.first}"`);
  return parts.join('; ');
}

/** DO tools' verify rules (step 3). */
function verifyDo(call: ApiCall, before: ComputerMap, after: ComputerMap, c: MapChanges, base: Omit<CallResult, 'ok' | 'verified' | 'line'>): CallResult {
  const args = call.args ?? {};
  const say = (verified: boolean, yes: string, no: string): CallResult => ({ ok: true, verified, ...base, line: verified ? yes : no });
  const target = String(args.element ?? '');
  const now = element(after, target) ?? (target ? undefined : after.window?.elements.find((e) => e.focused));
  const was = element(before, target);
  const text = String(args.text ?? '');
  // A press says only what the map shows changed: never the goal reached (the per-tool live run's "Pressed New
  // slide." with no slide added). Nothing that can be named changed: it says it can't see the result yet.
  // The pressed element only highlighted (selected itself) shows nothing done (the owner's simple-mode call: a Slack
  // row "pressed" with the same channel showing).
  const pressed = (what: string) => {
    const { selected, ...rest } = c;
    const seen = changeWords(selected && selected.ref === target ? rest : c, after);
    return say(Boolean(seen), `Pressed ${what}: ${seen}.`, `I pressed ${what}, but I can't see the result yet.`);
  };
  switch (call.tool) {
    case 'click': case 'press': return pressed(was?.label || 'it');
    case 'type': return say(Boolean(now && String(now.value ?? '').includes(text)), `${now?.label || 'The field'} says "${clip(now?.value, 80)}".`, now ? `I typed it, but ${now.label || 'the field'} says "${clip(now.value, 80)}".` : `I typed it, but I can't see it on screen.`);
    case 'replace': return say(String(now?.value ?? '').trim() === text.trim(), `${now?.label || 'The field'} says "${clip(now?.value, 80)}".`, `${now?.label || 'The field'} says "${clip(now?.value, 80)}", not "${clip(text, 80)}".`);
    case 'clear': return say(!String(now?.value ?? '').trim(), `${now?.label || 'The field'} is empty.`, `${now?.label || 'The field'} still says "${clip(now?.value, 80)}".`);
    case 'select': case 'highlight': return say(Boolean(now?.selected) || base.changed, `${was?.label || 'It'} is selected.`, `${was?.label || 'It'} isn't selected.`);
    case 'toggle': return say((now?.value ?? '') !== (was?.value ?? ''), `${was?.label} is ${now?.value === '1' ? 'on' : 'off'}.`, `${was?.label} didn't change.`);
    case 'choose': case 'set_value': { const want = String(args.option ?? args.value ?? ''); const v = String(now?.value ?? '').toLowerCase().includes(want.toLowerCase()); return say(v, `${was?.label || 'It'} is set to ${now?.value}.`, `${was?.label || 'It'} shows ${now?.value || 'something else'}, not ${want}.`); }
    case 'copy': case 'select_all': return say(true, call.tool === 'copy' ? 'Copied.' : 'Selected all.', '');
    case 'cut': case 'paste': return say(base.changed, call.tool === 'cut' ? 'Cut.' : 'Pasted.', `I ${call.tool === 'cut' ? 'cut' : 'pasted'}, but nothing on screen changed.`);
    case 'drag': return say(base.changed, 'Dragged.', 'I dragged it, but nothing on screen changed.');
    case 'key': return pressed(String(args.keys ?? 'the key'));
    default: return { ok: true, verified: false, ...base, line: 'Done, unchecked.' };
  }
}

/** The tools as JSON-schema tool definitions (name, description, input_schema), for a decider. */
export function toolDefinitions(m?: ComputerMap): Array<{ name: string; description: string; input_schema: Record<string, unknown> }> {
  return TOOLS.map((t) => {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [k, a] of Object.entries(t.args)) {
      if (!a.optional) required.push(k);
      if (a.type === 'enum') properties[k] = { type: 'string', enum: a.values };
      else if (a.type === 'number') properties[k] = { type: 'number' };
      else if (a.type === 'path') properties[k] = { type: 'array', items: { type: 'string' } };
      else if (a.type === 'call') properties[k] = { type: 'object' };
      else if (a.type === 'until') properties[k] = { type: 'object', properties: { divider: { type: 'string', maxLength: 60 }, count: { type: 'integer', minimum: 1 }, edge: { type: 'boolean', const: true } }, minProperties: 1, maxProperties: 1 };
      else if (a.type === 'bool') properties[k] = { type: 'boolean' };
      else if (a.type === 'list') properties[k] = { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: a.most ?? 12 };
      else if (a.type === 'by') properties[k] = { type: 'object', properties: { direction: { type: 'string', enum: ['larger', 'smaller'] }, amount: { type: 'string', enum: ['bit', 'some', 'lot'] } }, required: ['direction', 'amount'] };
      else if (a.type === 'text') properties[k] = { type: 'string', maxLength: a.max ?? 4000 };
      else properties[k] = { type: 'string', ...(m ? { enum: refsFor(m, a) } : {}) };
    }
    return { name: t.name, description: t.describe, input_schema: { type: 'object', properties, required, additionalProperties: false } };
  });
}

/** The refs in a map an argument may name. */
export function refsFor(m: ComputerMap, a: Extract<ArgSpec, { type: 'ref' }>): string[] {
  const out: string[] = [];
  for (const of of a.of) {
    if (of === 'app') out.push(...m.apps.map((x) => x.ref));
    if (of === 'window') out.push(...allWindows(m).map((x) => x.ref));
    if (of === 'desktop') out.push(...m.displays.flatMap((d) => d.desktops.map((s) => s.id)));
    if (of === 'structure') out.push(...(m.window?.structure ?? []).filter((s) => !a.kinds || a.kinds.includes(s.kind)).map((s) => s.ref));
    if (of === 'element') out.push(...(m.window?.elements ?? []).map((e) => e.ref));
    if (of === 'menu') out.push(...(m.window?.menus ?? []).filter((x) => !x.submenu).map((x) => x.ref));
  }
  return out;
}
