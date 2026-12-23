/*
 * computer-map.1: the whole computer as one JSON, OS-neutral (ENG-5836, the rebuild). Built in layers so reads stay
 * cheap:
 *   L0 session (always): displays > desktops, apps > windows, and where the focus is.
 *   L1 window structure (on demand): panes (sidebar, main, detail), toolbars, tab groups and tabs, lists and
 *      outlines, scroll areas with what they show, dialogs, sheets and popovers, and the menu bar by path.
 *   L2 elements (the focused window): each with a ref, role, label, value, frame, state, the actions it takes and
 *      the attributes it lets set, and the structure it sits in.
 * A platform's helper reads raw nodes (macOS: Accessibility, CGWindowList and CGS Spaces); this file builds the map
 * from them, the same for every platform. Refs are short (A1, W3, S2, E41, M12), stay the same for the same thing
 * across reads (a RefTable keyed by where it sits), and are never reused.
 *
 * Pure: no Electron, no I/O. The decider gets each ref, op and key as a choice built from this map.
 */

import { TERMINAL_APPS } from './voice-risky-actions';

export const COMPUTER_MAP_VERSION = 'computer-map.1';

/** Where a field came from: the accessibility tree, the window server, the Spaces API, AppleScript, or a vision model. */
export type MapSource = 'ax' | 'cg' | 'cgs' | 'applescript' | 'vision' | 'catalog';
export type Frame = [number, number, number, number];

export interface MapDesktop { id: string; index: number; current: boolean; fullscreen?: boolean }
export interface MapDisplay { id: string; frame: Frame; main: boolean; desktops: MapDesktop[] }
export interface MapWindow { ref: string; title: string; desktop: string | null; display: string | null; frame: Frame | null; focused: boolean; minimized: boolean; fullscreen: boolean; on_screen: boolean }
export interface MapApp { ref: string; name: string; bundle?: string; running: true; front: boolean; hidden: boolean; description?: string; windows: MapWindow[] }
export type StructureKind = 'window' | 'sidebar' | 'pane' | 'tab_group' | 'tab' | 'section' | 'list' | 'scroll_area' | 'dialog' | 'toolbar' | 'menu_bar' | 'web_area' | 'notification';
export interface MapScroll { first: string; last: string; can_up: boolean; can_down: boolean; visible?: [number, number]; total?: number }
export interface MapStructure {
  ref: string; kind: StructureKind; label: string; name?: 'sidebar' | 'main' | 'detail'; parent: string | null; frame: Frame | null;
  selected?: boolean; focused?: boolean; scroll?: MapScroll; source: MapSource;
}
export interface MapMenu { ref: string; path: string[]; enabled: boolean; shortcut?: string; checked?: boolean; submenu?: boolean }
export interface MapElement {
  ref: string; role: string; label: string; value?: string; frame: Frame | null; enabled: boolean; focused: boolean; selected: boolean;
  in: string | null; actions: string[]; settable: string[]; options?: string[]; date?: string; source: MapSource;
  /** A link's address (http, https or mailto). */
  url?: string;
}
export interface MapWindowDetail { ref: string; title: string; structure: MapStructure[]; menus: MapMenu[]; elements: MapElement[]; truncated: boolean; /** The page's address, in a browser. */ url?: string }
export interface ComputerMap {
  version: typeof COMPUTER_MAP_VERSION; today: string; displays: MapDisplay[]; apps: MapApp[]; installed: string[];
  focus: { app: string | null; window: string | null }; window: MapWindowDetail | null; digest: string;
}

/** The raw L0 a helper reads (the macOS helper's `windows` answer, contract v1.8). */
export interface RawSession {
  frontmost?: { app: string; bundle?: string; pid: number; own?: boolean } | null;
  running?: Array<{ app: string; bundle?: string; pid: number; hidden?: boolean; on_screen?: boolean; desktops?: number[] }>;
  desktops?: { current: number | null; list: Array<{ id: number; number: number; display: string | number; index: number; full_screen?: boolean; shown?: boolean }> } | null;
  everywhere?: Array<{ id: number; pid: number; app: string; title: string; own?: boolean; on_screen?: boolean; desktop: number | null; hidden?: boolean; x: number; y: number; width: number; height: number }>;
}
export interface RawDisplay { id: number | string; x: number; y: number; width_pt: number; height_pt: number; main?: boolean; uuid?: string }
/** One raw node of a window read (the macOS helper's `map_window`, contract v1.13). */
export interface RawNode {
  k: string[]; p: number; role: string; subrole?: string; title?: string; label?: string; placeholder?: string; ident?: string; value?: string;
  frame?: Frame; enabled?: boolean; focused?: boolean; selected?: boolean; actions?: string[]; settable?: string[];
  scroll_v?: number; scroll_h?: number; rows?: number; visible_rows?: number; children?: number; url?: string;
  /** A terminal's text area (map_window terminal_tail): its buffer's last lines, and whether more come before. */
  lines?: string[]; lines_cut?: boolean;
}
export interface RawWindowRead { nodes: RawNode[]; menus?: Array<{ path: string[]; enabled: boolean; shortcut?: string; checked?: boolean; submenu?: boolean }>; truncated?: boolean; window_title?: string }

/** The most a map's window holds. */
export const MAP_MOST = { elements: 400, structure: 120, menus: 300, label: 80, value: 200 } as const;

const clip = (v: unknown, n: number): string => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/** Short refs by stable key, one counter per prefix; never reused. */
export class RefTable {
  private byKey = new Map<string, string>();
  private next = new Map<string, number>();
  ref(prefix: string, key: string): string {
    const full = `${prefix}|${key}`;
    const had = this.byKey.get(full);
    if (had) return had;
    const n = (this.next.get(prefix) ?? 0) + 1;
    this.next.set(prefix, n);
    const ref = `${prefix}${n}`;
    this.byKey.set(full, ref);
    return ref;
  }
  /** The key a ref was made for (without its prefix), or null. */
  keyOf(ref: string): string | null {
    for (const [full, r] of this.byKey) if (r === ref) return full.slice(full.indexOf('|') + 1);
    return null;
  }
  get size(): number { return this.byKey.size; }
}

/** A short, stable hash (FNV-1a, 32 bits) as hex. */
export function mapHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

// L0 -------------------------------------------------------------------------------------------------------------

/**
 * The session: displays with their desktops, the running apps with their windows (on any desktop, minimized ones
 * too), and the focus. `own` windows (this app's) are left out. `descriptions`: app name (lowercase) -> one line.
 */
/* The parts of a window title that change on their own: unread counts and "N new items" badges (the owner's simple-mode
   call: Slack's "… - 5 new items - Slack" moved while a step ran, and the window read as another one). The server's
   stable_title, mirrored. */
const VOLATILE_TITLE = /\(\d+\+?\)|\[\d+\+?\]|\b\d+\+? (?:new|unread)(?: (?:items?|messages?|notifications?|mentions?|emails?))?\b|^[^\p{L}\p{N}_]*\d+\+?[^\p{L}\p{N}_]+(?=[\p{L}\p{N}_])|[•●]/giu;
/** A window title without its volatile parts ("Inbox (3) - Gmail" -> "Inbox - Gmail"): the window's identity. */
export function stableTitle(title: unknown): string {
  const text = String(title ?? '').replace(VOLATILE_TITLE, ' ');
  return text.replace(/(?:\s*[-–—|·:]\s*){2,}/gu, ' - ').split(/\s+/u).filter(Boolean).join(' ').replace(/^[\s\-–—|·:]+|[\s\-–—|·:]+$/gu, '');
}
/** The terminal apps by name. Their titles are the program in them's to rewrite (a status, a spinner): never what the
 * window shows, and their text area's value is the whole scrollback, never the line being typed. */
// One list of terminal apps, the guards' (voice-risky-actions.ts).
export { TERMINAL_APPS };
export const terminalApp = (app: unknown): boolean => TERMINAL_APPS.test(String(app ?? '').trim());
/** Whether two titles name the same thing once their badges are set aside. */
export const sameStableTitle = (a: unknown, b: unknown): boolean => stableTitle(a).toLowerCase() === stableTitle(b).toLowerCase();

/**
 * Whether the window server's title and Accessibility's are the same window's. A browser's AX title carries its
 * app's name ("Q3 plan - Google Chrome"), the window server's doesn't ("Q3 plan"): every live map read the focus
 * wrong for that.
 */
export function sameWindowTitle(cg: string, ax: string, app: string): boolean {
  if (!cg || !ax) return false;
  const same = (c: string, x: string) => c === x || [' - ', ' – ', ' — '].some((dash) => x === `${c}${dash}${app}` || (x.startsWith(`${c}${dash}`) && Boolean(app) && x.endsWith(app)));
  // Read a moment apart, a chat's unread badge may have moved between the two ("5 new items", "(3)").
  return same(cg, ax) || (Boolean(stableTitle(cg)) && same(stableTitle(cg), stableTitle(ax)));
}

export function buildSession(raw: RawSession, displays: RawDisplay[], refs: RefTable, { descriptions = {}, focusedTitle = '' }: { descriptions?: Record<string, string>; focusedTitle?: string } = {}): Pick<ComputerMap, 'displays' | 'apps' | 'focus'> {
  const displayRef = (id: string | number) => refs.ref('D', String(id));
  const list = raw.desktops?.list ?? [];
  const desktopRef = (num: number | null | undefined) => (num === null || num === undefined ? null : refs.ref('S', String(list.find((d) => d.number === num)?.id ?? num)));
  const mapDisplays: MapDisplay[] = displays.map((d) => {
    const ids = [String(d.id), String(d.uuid ?? '')];
    return {
      id: displayRef(d.id), frame: [Math.round(d.x), Math.round(d.y), Math.round(d.width_pt), Math.round(d.height_pt)], main: Boolean(d.main),
      desktops: list.filter((s) => ids.includes(String(s.display)) || displays.length === 1).sort((a, b) => a.index - b.index)
        .map((s) => ({ id: desktopRef(s.number) as string, index: s.index, current: s.number === raw.desktops?.current || Boolean(s.shown), ...(s.full_screen ? { fullscreen: true } : {}) })),
    };
  });
  const displayOf = (w: { x: number; y: number; width: number; height: number }) => {
    const cx = w.x + w.width / 2;
    const cy = w.y + w.height / 2;
    const d = displays.find((s) => cx >= s.x && cx < s.x + s.width_pt && cy >= s.y && cy < s.y + s.height_pt);
    return d ? displayRef(d.id) : null;
  };
  const front = raw.frontmost && !raw.frontmost.own ? raw.frontmost : null;
  const windows = (raw.everywhere ?? []).filter((w) => !w.own);
  let focusWindow: string | null = null;
  const apps: MapApp[] = (raw.running ?? []).map((a) => {
    const isFront = Boolean(front && front.pid === a.pid);
    const mine = windows.filter((w) => w.pid === a.pid);
    // The front app's focused window: the one titled as AX says, else its topmost on screen.
    const focusedId = isFront ? (mine.find((w) => w.on_screen && sameWindowTitle(w.title, focusedTitle, a.app)) ?? mine.find((w) => w.on_screen))?.id : undefined;
    const ws: MapWindow[] = mine.map((w) => {
      const ref = refs.ref('W', String(w.id));
      if (w.id === focusedId) focusWindow = ref;
      return {
        ref, title: clip(w.title, MAP_MOST.label), desktop: desktopRef(w.desktop), display: displayOf(w),
        frame: [Math.round(w.x), Math.round(w.y), Math.round(w.width), Math.round(w.height)],
        focused: w.id === focusedId,
        // Minimized: not on screen, its app not hidden, and on no desktop (CGS has no Space for it) or on the desktop
        // shown (a minimized window keeps its Space on recent macOS: the live per-tool run read every one as not).
        minimized: !w.hidden && !w.on_screen && (w.desktop === null || (w.desktop === raw.desktops?.current && !list.some((d) => d.number === w.desktop && d.full_screen))),
        fullscreen: list.some((s) => s.number === w.desktop && s.full_screen),
        on_screen: Boolean(w.on_screen),
      };
    });
    const description = descriptions[a.app.toLowerCase()];
    return { ref: refs.ref('A', a.bundle || a.app), name: a.app, ...(a.bundle ? { bundle: a.bundle } : {}), running: true as const, front: isFront, hidden: Boolean(a.hidden), ...(description ? { description } : {}), windows: ws };
  });
  const frontApp = apps.find((a) => a.front) ?? null;
  return { displays: mapDisplays, apps, focus: { app: frontApp?.ref ?? null, window: focusWindow } };
}

// L1 / L2 --------------------------------------------------------------------------------------------------------

const ROLE: Record<string, string> = {
  AXButton: 'button', AXTextField: 'textfield', AXTextArea: 'textarea', AXSearchField: 'searchfield', AXComboBox: 'combobox',
  AXCheckBox: 'checkbox', AXRadioButton: 'radio', AXPopUpButton: 'popup', AXMenuButton: 'menubutton', AXSlider: 'slider',
  AXIncrementor: 'stepper', AXLink: 'link', AXRow: 'row', AXCell: 'cell', AXStaticText: 'statictext', AXImage: 'image',
  AXMenuItem: 'menuitem', AXMenuBarItem: 'menubaritem', AXTab: 'tab', AXDisclosureTriangle: 'disclosure', AXHeading: 'heading',
  AXColorWell: 'colorwell', AXDateField: 'datefield', AXValueIndicator: 'indicator', AXProgressIndicator: 'progress',
};
const ACTION: Record<string, string> = {
  AXPress: 'press', AXShowMenu: 'show_menu', AXIncrement: 'increment', AXDecrement: 'decrement', AXConfirm: 'confirm',
  AXPick: 'pick', AXCancel: 'cancel', AXRaise: 'raise', AXScrollToVisible: 'scroll_to_visible', AXShowDefaultUI: 'show_default',
  AXShowAlternateUI: 'show_alternate',
};
const SETTABLE: Record<string, string> = { AXValue: 'value', AXSelected: 'selected', AXFocused: 'focused', AXSelectedTextRange: 'text_range' };
const DIALOG_SUBROLES = new Set(['AXDialog', 'AXSystemDialog', 'AXApplicationDialog', 'AXApplicationAlertDialog', 'AXFloatingWindow']);
const LIST_ROLES = new Set(['AXOutline', 'AXList', 'AXTable', 'AXBrowser', 'AXCollection']);
const TEXT_ROLES = new Set(['AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox']);

/** A raw node's structure kind, or null when it is no structure the map names. */
export function structureKind(n: Pick<RawNode, 'role' | 'subrole'>): StructureKind | null {
  if (n.role === 'AXWindow') return DIALOG_SUBROLES.has(n.subrole ?? '') ? 'dialog' : 'window';
  if (n.role === 'AXSheet' || n.role === 'AXDialog' || n.role === 'AXPopover' || DIALOG_SUBROLES.has(n.subrole ?? '')) return 'dialog';
  if (n.role === 'AXSplitGroup') return 'pane';
  if (n.role === 'AXToolbar') return 'toolbar';
  if (n.role === 'AXTabGroup') return 'tab_group';
  if (n.role === 'AXMenuBar') return 'menu_bar';
  if (n.role === 'AXScrollArea') return 'scroll_area';
  if (n.role === 'AXWebArea') return 'web_area';
  if (LIST_ROLES.has(n.role)) return 'list';
  // A web page's landmarks (<nav>, <main>, <aside>): its panes.
  if (n.role === 'AXGroup' && LANDMARKS[n.subrole ?? '']) return 'pane';
  return null;
}

/** A web landmark's pane name. */
const LANDMARKS: Record<string, 'sidebar' | 'main' | 'detail'> = { AXLandmarkNavigation: 'sidebar', AXLandmarkMain: 'main', AXLandmarkComplementary: 'detail' };

const nameOf = (n: RawNode): string => clip(n.title || n.label || n.placeholder || n.ident || '', MAP_MOST.label);

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * A chat's date divider as a date ("Today", "Yesterday", "Monday", "Monday, December 16th", "Dec 16, 2026"), read
 * against `today` (YYYY-MM-DD, the person's local date); null when the text is no date.
 */
export function dividerDate(text: string, today: string): string | null {
  const t = text.trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ');
  if (!t || t.length > 40 || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const base = new Date(`${today}T00:00:00Z`);
  const minus = (days: number) => { const d = new Date(base); d.setUTCDate(d.getUTCDate() - days); return iso(d); };
  if (t === 'today') return today;
  if (t === 'yesterday') return minus(1);
  const wd = WEEKDAYS.indexOf(t);
  if (wd >= 0) return minus(((base.getUTCDay() - wd) + 7) % 7 || 7);
  const m = /^(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]* )?([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(t);
  if (!m) return null;
  const month = MONTHS.findIndex((x) => x.startsWith(m[1]!.slice(0, 3)) && m[1]!.length >= 3);
  if (month < 0) return null;
  const day = Number(m[2]);
  let year = m[3] ? Number(m[3]) : base.getUTCFullYear();
  let d = new Date(Date.UTC(year, month, day));
  // No year, and later than today: last year's.
  if (!m[3] && d > base) { year -= 1; d = new Date(Date.UTC(year, month, day)); }
  return d.getUTCDate() === day ? iso(d) : null;
}

const inside = (f: Frame | undefined | null, box: Frame | undefined | null): boolean => {
  if (!f || !box) return false;
  const cx = f[0] + f[2] / 2;
  const cy = f[1] + f[3] / 2;
  return cx >= box[0] && cx <= box[0] + box[2] && cy >= box[1] && cy <= box[1] + box[3];
};

/**
 * The focused window's L1 (and L2, when the read holds its elements): structure with panes named, scroll areas with
 * what they show, menus by path, elements with refs and the structure each sits in. `windowRef`: the L0 ref.
 */
export function buildWindow(read: RawWindowRead, refs: RefTable, { windowRef, today, appKey }: { windowRef: string; today: string; appKey: string }): MapWindowDetail {
  const nodes = read.nodes ?? [];
  // Keyed by the window's own ref, not its first path key (its role and title): a page whose title changes keeps
  // its elements' refs, so a step's diff can follow them (every element was new to the diff after a title change).
  const keyOf = (n: RawNode) => `${appKey}/${windowRef}/${n.k.slice(1).join('/')}`;
  const structRef = new Map<number, string>();
  const structure: MapStructure[] = [];
  const nearest = (i: number): string | null => {
    for (let p = nodes[i]?.p ?? -1, guard = 0; p >= 0 && guard < 200; p = nodes[p]?.p ?? -1, guard += 1) if (structRef.has(p)) return structRef.get(p)!;
    return null;
  };
  // Structure first: each kind with its parent structure.
  nodes.forEach((n, i) => {
    const kind = structureKind(n);
    if (!kind) return;
    if (kind === 'window' && n.p >= 0) return;
    const ref = kind === 'window' ? windowRef : refs.ref('S', keyOf(n));
    structRef.set(i, ref);
    if (kind === 'window') return;
    const landmark = n.role === 'AXGroup' ? LANDMARKS[n.subrole ?? ''] : undefined;
    structure.push({ ref, kind, label: nameOf(n), ...(landmark ? { name: landmark } : {}), parent: nearest(i) ?? windowRef, frame: n.frame ?? null, ...(n.selected ? { selected: true } : {}), ...(n.focused ? { focused: true } : {}), source: 'ax' });
  });
  // Tabs: a tab group's radio buttons or tabs, with the one selected (the value 1, or `selected`).
  nodes.forEach((n, i) => {
    const parent = nodes[n.p];
    if (!parent || parent.role !== 'AXTabGroup' || !(n.role === 'AXRadioButton' || n.role === 'AXTab')) return;
    const ref = refs.ref('S', keyOf(n));
    structRef.set(i, ref);
    structure.push({ ref, kind: 'tab', label: nameOf(n) || clip(n.value, MAP_MOST.label), parent: structRef.get(n.p) ?? windowRef, frame: n.frame ?? null, ...(n.selected || n.value === '1' ? { selected: true } : {}), source: 'ax' });
  });
  nameStructure(structure, nodes, structRef);
  // Elements: everything named, valued or actionable that is no structure (L2).
  const elements: MapElement[] = [];
  const rowLabel = (i: number): string => {
    // A row or cell named only by the text inside it: the first static text or field under it.
    for (let j = i + 1; j < nodes.length && j < i + 40; j += 1) {
      let p = nodes[j]!.p;
      let under = false;
      for (let g = 0; p >= 0 && g < 6; p = nodes[p]!.p, g += 1) if (p === i) { under = true; break; }
      if (!under) continue;
      const t = nodes[j]!;
      const text = t.role === 'AXStaticText' ? (t.value || nameOf(t)) : TEXT_ROLES.has(t.role) ? (t.value || nameOf(t)) : '';
      if (text) return clip(text, MAP_MOST.label);
    }
    return '';
  };
  nodes.forEach((n, i) => {
    if (structRef.has(i)) return;
    if (TEXT_ROLES.has(nodes[n.p]?.role ?? '')) return;
    let label = nameOf(n);
    const actions = (n.actions ?? []).map((a) => ACTION[a]).filter((a): a is string => Boolean(a));
    if (!label && (n.role === 'AXRow' || n.role === 'AXCell' || n.role === 'AXButton' || n.role === 'AXLink')) label = rowLabel(i);
    const value = n.role === 'AXStaticText' && !n.title && !n.label ? '' : clip(n.value, MAP_MOST.value);
    const shown = label || (n.role === 'AXStaticText' ? clip(n.value, MAP_MOST.label) : '');
    if (!shown && !value && !actions.length && !TEXT_ROLES.has(n.role)) return;
    let role = ROLE[n.role] ?? (n.role.startsWith('AX') ? n.role.slice(2).toLowerCase() : n.role.toLowerCase());
    if (n.role === 'AXCheckBox' && n.subrole === 'AXSwitch') role = 'switch';
    if (n.role === 'AXTextField' && n.subrole === 'AXSearchField') role = 'searchfield';
    const within = nearest(i);
    const holder = structure.find((s) => s.ref === within);
    // A date divider in a list or scroll area: a heading or a static text that reads as a date.
    const date = (role === 'statictext' || role === 'heading') && holder && (holder.kind === 'list' || holder.kind === 'scroll_area' || holder.kind === 'web_area') ? dividerDate(shown, today) : null;
    if (date) role = 'divider';
    elements.push({
      ref: refs.ref('E', keyOf(n)), role, label: shown, ...(value ? { value } : {}), frame: n.frame ?? null, enabled: n.enabled !== false,
      focused: Boolean(n.focused), selected: Boolean(n.selected), in: within, actions,
      settable: (n.settable ?? []).map((a) => SETTABLE[a]).filter((a): a is string => Boolean(a)),
      ...(date ? { date } : {}), ...(n.url && n.role === 'AXLink' ? { url: n.url.slice(0, 2000) } : {}), source: 'ax',
    });
  });
  // Scroll areas: what they show, from the elements inside them; can_up/can_down from the scroll bar's value.
  for (const s of structure) {
    if (s.kind !== 'scroll_area' && s.kind !== 'list' && s.kind !== 'sidebar' && !(s.kind === 'pane' && s.name)) continue;
    const i = [...structRef.entries()].find(([, r]) => r === s.ref)?.[0];
    const n = i === undefined ? null : nodes[i];
    // Everything under it, however deep (a web pane's rows sit a few groups down).
    const holds = new Set([s.ref]);
    for (let grew = true; grew;) { grew = false; for (const x of structure) if (x.parent && holds.has(x.parent) && !holds.has(x.ref)) { holds.add(x.ref); grew = true; } }
    const mine = elements.filter((e) => e.label && e.in && holds.has(e.in));
    const shown = mine.filter((e) => inside(e.frame, s.frame)).sort((a, b) => (a.frame?.[1] ?? 0) - (b.frame?.[1] ?? 0));
    if (!n || (!shown.length && n.scroll_v === undefined && n.rows === undefined)) continue;
    const v = n.scroll_v;
    // Its row count: its own, else the list it holds.
    const inner = [...structRef.entries()].filter(([, r]) => structure.some((x) => x.ref === r && x.parent === s.ref && x.kind === 'list')).map(([j]) => nodes[j]!);
    const rows = n.rows !== undefined && n.rows >= 0 ? n.rows : inner.find((x) => x.rows !== undefined && x.rows >= 0)?.rows;
    s.scroll = {
      first: shown[0]?.label ?? '', last: shown.at(-1)?.label ?? '',
      // Without a scroll bar's value (a web page's pane), from its own items laid out above or below what shows.
      can_up: v === undefined ? Boolean(s.frame) && mine.some((e) => e.frame && e.frame[1] + e.frame[3] <= s.frame![1]) : v > 0.001,
      can_down: v === undefined ? Boolean(s.frame) && mine.some((e) => e.frame && e.frame[1] >= s.frame![1] + s.frame![3]) : v < 0.999,
      ...(rows !== undefined ? { total: rows } : {}),
    };
  }
  const menus: MapMenu[] = (read.menus ?? []).slice(0, MAP_MOST.menus).map((m) => ({
    ref: refs.ref('M', `${appKey}/${m.path.join('/')}`), path: m.path.map((p) => clip(p, MAP_MOST.label)), enabled: m.enabled !== false,
    ...(m.shortcut ? { shortcut: m.shortcut } : {}), ...(m.checked ? { checked: true } : {}), ...(m.submenu ? { submenu: true } : {}),
  }));
  const page = nodes.find((n) => n.role === 'AXWebArea' && n.url)?.url;
  return { ref: windowRef, title: clip(read.window_title, MAP_MOST.label), structure: structure.slice(0, MAP_MOST.structure), menus, elements: rankElements(elements), truncated: Boolean(read.truncated), ...(page ? { url: page.slice(0, 2000) } : {}) };
}

/**
 * Panes named by where they sit: in a split group, the leftmost narrow child is the sidebar, the widest the main
 * pane, one to its right the detail. With no split group, a tall list or scroll area in the window's left third
 * is the sidebar and the largest other one the main pane.
 */
function nameStructure(structure: MapStructure[], nodes: RawNode[], structRef: Map<number, string>): void {
  const areas = structure.filter((s) => (s.kind === 'scroll_area' || s.kind === 'list' || s.kind === 'web_area') && s.frame && s.frame[2] > 40 && s.frame[3] > 80);
  const win = nodes[0]?.frame ?? null;
  const named = (s: MapStructure | undefined, name: 'sidebar' | 'main' | 'detail') => { if (s && !s.name && !structure.some((x) => x.name === name)) s.name = name; };
  // Outermost areas only (a list inside a scroll area is the same pane).
  const outer = areas.filter((a) => !areas.some((b) => b !== a && b.ref === a.parent));
  if (outer.length && win) {
    const third = win[0] + win[2] / 3;
    const sorted = [...outer].sort((a, b) => a.frame![0] - b.frame![0]);
    const side = sorted.find((a) => a.frame![0] + a.frame![2] <= third + 40 && a.frame![3] >= win[3] * 0.4 && a.frame![2] < win[2] * 0.45);
    named(side, 'sidebar');
    const main = [...outer].filter((a) => a !== side).sort((a, b) => b.frame![2] * b.frame![3] - a.frame![2] * a.frame![3])[0];
    named(main, 'main');
    const detail = main ? sorted.find((a) => a !== side && a !== main && a.frame![0] >= main.frame![0] + main.frame![2] - 20 && a.frame![3] >= win[3] * 0.3) : undefined;
    named(detail, 'detail');
  }
  // The sidebar's kind says what it is.
  for (const s of structure) if (s.name === 'sidebar' && s.kind === 'scroll_area') s.kind = 'sidebar';
  void structRef;
}

/** At most MAP_MOST.elements, keeping read order: the focused one, dialogs' and actionable elements first. */
function rankElements(all: MapElement[]): MapElement[] {
  if (all.length <= MAP_MOST.elements) return all;
  const score = (e: MapElement) => (e.focused ? 0 : e.selected ? 1 : e.role === 'divider' ? 2 : e.actions.length || e.settable.length ? 3 : 4);
  const keep = new Set(all.map((e, i) => [score(e), i, e] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, MAP_MOST.elements).map((x) => x[2]));
  return all.filter((e) => keep.has(e));
}

/** The map's digest: what a step can change (focus, titles, structure selected and scrolled, values, dialogs). */
export function mapDigest(m: Omit<ComputerMap, 'digest'>): string {
  const w = m.window;
  return mapHash(JSON.stringify([
    m.focus, m.apps.filter((a) => a.front).map((a) => a.windows.map((x) => [x.ref, x.title, x.minimized, x.desktop])),
    m.displays.map((d) => d.desktops.filter((s) => s.current).map((s) => s.id)),
    w ? [w.title, w.structure.map((s) => [s.ref, s.selected, s.scroll?.first, s.scroll?.last]), w.elements.filter((e) => e.focused || e.selected || e.value).map((e) => [e.ref, e.focused, e.selected, e.value]),
      // Which elements there are, by name: one coming, going or renamed (a list refilled) is a change too.
      mapHash(w.elements.map((e) => `${e.ref}=${e.label}`).join('\u0001'))] : null,
  ]));
}

/** The whole map: L0 always; the focused window's L1/L2 when its read is given. */
export function buildMap({ session, displays, window, refs, today, installed = [], descriptions = {} }: {
  session: RawSession; displays: RawDisplay[]; window?: RawWindowRead | null; refs: RefTable; today: string; installed?: string[]; descriptions?: Record<string, string>;
}): ComputerMap {
  const l0 = buildSession(session, displays, refs, { descriptions, focusedTitle: window?.window_title ?? '' });
  const front = l0.apps.find((a) => a.front);
  const detail = window && l0.focus.window && front ? buildWindow(window, refs, { windowRef: l0.focus.window, today, appKey: front.bundle || front.name }) : null;
  const running = new Set(l0.apps.map((a) => a.name.toLowerCase()));
  const base = { version: COMPUTER_MAP_VERSION, today, ...l0, installed: installed.filter((n) => !running.has(n.toLowerCase())).slice(0, 200), window: detail } as const;
  return { ...base, digest: mapDigest(base) };
}

/** A map ref's structure or element, or null. */
export function findRef(m: ComputerMap, ref: string): { structure?: MapStructure; element?: MapElement; menu?: MapMenu; window?: MapWindow; app?: MapApp } | null {
  const w = m.window;
  const structure = w?.structure.find((s) => s.ref === ref);
  if (structure) return { structure };
  const element = w?.elements.find((e) => e.ref === ref);
  if (element) return { element };
  const menu = w?.menus.find((x) => x.ref === ref);
  if (menu) return { menu };
  for (const app of m.apps) {
    if (app.ref === ref) return { app };
    const win = app.windows.find((x) => x.ref === ref);
    if (win) return { window: win, app };
  }
  return null;
}

// Coverage --------------------------------------------------------------------------------------------------------

/** One row of the coverage matrix: a map field, where it comes from, and how often a read had it. */
export interface CoverageRow { field: string; source: MapSource | 'vision-needed'; have: number; of: number }

/**
 * What a map got from where, measured: per field, how many of the items that could carry it did. Unlabeled
 * actionable elements are the ones a vision model would have to name ("vision-needed").
 */
export function mapCoverage(m: ComputerMap): CoverageRow[] {
  const rows: CoverageRow[] = [];
  const add = (field: string, source: CoverageRow['source'], have: number, of: number) => rows.push({ field, source, have, of });
  const wins = m.apps.flatMap((a) => a.windows);
  add('displays.frame', 'cg', m.displays.length, m.displays.length);
  add('desktops', 'cgs', m.displays.reduce((n, d) => n + d.desktops.length, 0) > 0 ? 1 : 0, 1);
  add('apps.description', 'catalog', m.apps.filter((a) => a.description).length, m.apps.length);
  add('windows.title', 'cg', wins.filter((w) => w.title).length, wins.length);
  add('windows.desktop', 'cgs', wins.filter((w) => w.desktop || w.minimized).length, wins.length);
  const w = m.window;
  if (!w) return rows;
  const els = w.elements;
  // Controls a person would act on (a web page's generic groups, which Chromium gives a menu action, are none).
  const actionable = els.filter((e) => ['button', 'link', 'row', 'cell', 'checkbox', 'switch', 'radio', 'popup', 'menubutton', 'tab', 'menuitem', 'disclosure', 'slider', 'stepper'].includes(e.role)
    || (e.role === 'image' && e.actions.includes('press')));
  add('structure.panes_named', 'ax', w.structure.filter((s) => s.name).length > 0 ? 1 : 0, 1);
  add('structure.tabs', 'ax', w.structure.filter((s) => s.kind === 'tab').length, w.structure.filter((s) => s.kind === 'tab' || s.kind === 'tab_group').length);
  add('structure.scroll_range', 'ax', w.structure.filter((s) => s.scroll).length, w.structure.filter((s) => s.kind === 'scroll_area' || s.kind === 'sidebar' || s.kind === 'list').length);
  add('menus', 'ax', w.menus.length > 0 ? 1 : 0, 1);
  add('elements.label', 'ax', actionable.filter((e) => e.label).length, actionable.length);
  add('elements.label', 'vision-needed', actionable.filter((e) => !e.label).length, actionable.length);
  add('elements.frame', 'ax', els.filter((e) => e.frame).length, els.length);
  add('elements.actions', 'ax', actionable.filter((e) => e.actions.length).length, actionable.length);
  const editable = els.filter((e) => ['textfield', 'textarea', 'searchfield', 'combobox', 'slider'].includes(e.role));
  add('elements.settable', 'ax', editable.filter((e) => e.settable.includes('value')).length, editable.length);
  add('structure.sidebar_named', 'ax', w.structure.some((s) => s.name === 'sidebar') ? 1 : 0, 1);
  add('elements.selected_state', 'ax', els.filter((e) => e.selected).length > 0 ? 1 : 0, 1);
  add('elements.dividers', 'ax', els.filter((e) => e.role === 'divider').length, els.filter((e) => e.role === 'divider').length);
  return rows;
}

/** The JSON Schema of computer-map.1 (draft 2020-12), for the server to vendor and check against. */
export const COMPUTER_MAP_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'computer-map.1',
  type: 'object',
  required: ['version', 'today', 'displays', 'apps', 'installed', 'focus', 'window', 'digest'],
  $defs: {
    frame: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
    source: { enum: ['ax', 'cg', 'cgs', 'applescript', 'vision', 'catalog'] },
  },
  properties: {
    version: { const: COMPUTER_MAP_VERSION },
    today: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    digest: { type: 'string' },
    installed: { type: 'array', items: { type: 'string' } },
    focus: { type: 'object', properties: { app: { type: ['string', 'null'] }, window: { type: ['string', 'null'] } } },
    displays: { type: 'array', items: { type: 'object', required: ['id', 'frame', 'main', 'desktops'], properties: {
      id: { type: 'string' }, frame: { $ref: '#/$defs/frame' }, main: { type: 'boolean' },
      desktops: { type: 'array', items: { type: 'object', required: ['id', 'index', 'current'], properties: { id: { type: 'string' }, index: { type: 'integer' }, current: { type: 'boolean' }, fullscreen: { type: 'boolean' } } } },
    } } },
    apps: { type: 'array', items: { type: 'object', required: ['ref', 'name', 'running', 'front', 'hidden', 'windows'], properties: {
      ref: { type: 'string' }, name: { type: 'string' }, bundle: { type: 'string' }, running: { const: true }, front: { type: 'boolean' }, hidden: { type: 'boolean' }, description: { type: 'string' },
      windows: { type: 'array', items: { type: 'object', required: ['ref', 'title', 'desktop', 'display', 'frame', 'focused', 'minimized', 'fullscreen', 'on_screen'], properties: {
        ref: { type: 'string' }, title: { type: 'string' }, desktop: { type: ['string', 'null'] }, display: { type: ['string', 'null'] }, frame: { oneOf: [{ $ref: '#/$defs/frame' }, { type: 'null' }] },
        focused: { type: 'boolean' }, minimized: { type: 'boolean' }, fullscreen: { type: 'boolean' }, on_screen: { type: 'boolean' },
      } } },
    } } },
    window: { oneOf: [{ type: 'null' }, { type: 'object', required: ['ref', 'title', 'structure', 'menus', 'elements', 'truncated'], properties: {
      ref: { type: 'string' }, title: { type: 'string' }, truncated: { type: 'boolean' }, url: { type: 'string' },
      structure: { type: 'array', items: { type: 'object', required: ['ref', 'kind', 'label', 'parent', 'frame', 'source'], properties: {
        ref: { type: 'string' }, kind: { enum: ['window', 'sidebar', 'pane', 'tab_group', 'tab', 'section', 'list', 'scroll_area', 'dialog', 'toolbar', 'menu_bar', 'web_area', 'notification'] },
        label: { type: 'string' }, name: { enum: ['sidebar', 'main', 'detail'] }, parent: { type: ['string', 'null'] }, frame: { oneOf: [{ $ref: '#/$defs/frame' }, { type: 'null' }] },
        selected: { type: 'boolean' }, focused: { type: 'boolean' }, source: { $ref: '#/$defs/source' },
        scroll: { type: 'object', required: ['first', 'last', 'can_up', 'can_down'], properties: { first: { type: 'string' }, last: { type: 'string' }, can_up: { type: 'boolean' }, can_down: { type: 'boolean' }, visible: { type: 'array', items: { type: 'integer' } }, total: { type: 'integer' } } },
      } } },
      menus: { type: 'array', items: { type: 'object', required: ['ref', 'path', 'enabled'], properties: { ref: { type: 'string' }, path: { type: 'array', items: { type: 'string' } }, enabled: { type: 'boolean' }, shortcut: { type: 'string' }, checked: { type: 'boolean' }, submenu: { type: 'boolean' } } } },
      elements: { type: 'array', items: { type: 'object', required: ['ref', 'role', 'label', 'frame', 'enabled', 'focused', 'selected', 'in', 'actions', 'settable', 'source'], properties: {
        ref: { type: 'string' }, role: { type: 'string' }, label: { type: 'string' }, value: { type: 'string' }, frame: { oneOf: [{ $ref: '#/$defs/frame' }, { type: 'null' }] },
        enabled: { type: 'boolean' }, focused: { type: 'boolean' }, selected: { type: 'boolean' }, in: { type: ['string', 'null'] },
        actions: { type: 'array', items: { type: 'string' } }, settable: { type: 'array', items: { type: 'string' } }, options: { type: 'array', items: { type: 'string' } },
        date: { type: 'string' }, url: { type: 'string' }, source: { $ref: '#/$defs/source' },
      } } },
    } }] },
  },
} as const;
